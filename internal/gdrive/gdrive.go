package gdrive

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"strings"
	"sync"
	"time"

	"internal-photo-vault/internal/store"
)

const (
	defaultVaultFolderName = "Kho_Anh_Noi_Bo_Vault"
	remoteStateFileName    = "_vault_state_db.json"
)

type SyncManager struct {
	store       *store.VaultStore
	httpClient  *http.Client
	mu          sync.Mutex
	accessToken string
	tokenExpiry time.Time
	syncMu      sync.Mutex
	lastSyncErr string
}

func NewSyncManager(vs *store.VaultStore) *SyncManager {
	sm := &SyncManager{
		store: vs,
		httpClient: &http.Client{
			Timeout: 90 * time.Second,
		},
	}
	vs.SetSyncCallback(func(snapshot []byte) error {
		return sm.PushStateToDrive(snapshot)
	})
	return sm
}

func (sm *SyncManager) IsConfigured() bool {
	cfg := sm.store.GetDriveConfig()
	return cfg.ClientID != "" && cfg.RefreshToken != ""
}

func (sm *SyncManager) LastSyncError() string {
	sm.mu.Lock()
	defer sm.mu.Unlock()
	return sm.lastSyncErr
}

func (sm *SyncManager) setLastErr(err error) {
	sm.mu.Lock()
	defer sm.mu.Unlock()
	if err == nil {
		sm.lastSyncErr = ""
	} else {
		sm.lastSyncErr = err.Error()
	}
}

// BuildAuthURL constructs the OAuth2 consent screen URL (with PKCE S256 support) for the Admin's Google Drive.
func (sm *SyncManager) BuildAuthURL(clientID, redirectURI, stateNonce, codeVerifier string) string {
	v := url.Values{}
	v.Set("client_id", clientID)
	v.Set("redirect_uri", redirectURI)
	v.Set("response_type", "code")
	v.Set("scope", "https://www.googleapis.com/auth/drive email profile")
	v.Set("access_type", "offline")
	v.Set("prompt", "consent")
	v.Set("state", stateNonce)
	if codeVerifier != "" {
		sum := sha256.Sum256([]byte(codeVerifier))
		challenge := base64.RawURLEncoding.EncodeToString(sum[:])
		v.Set("code_challenge", challenge)
		v.Set("code_challenge_method", "S256")
	}
	return "https://accounts.google.com/o/oauth2/v2/auth?" + v.Encode()
}

// ExchangeCode exchanges the OAuth2 authorization code (supporting both Client Secret and PKCE) for a persistent refresh_token.
func (sm *SyncManager) ExchangeCode(clientID, clientSecret, code, redirectURI, codeVerifier string) (refreshToken, accessToken, email string, err error) {
	form := url.Values{}
	form.Set("code", code)
	form.Set("client_id", clientID)
	if strings.TrimSpace(clientSecret) != "" {
		form.Set("client_secret", strings.TrimSpace(clientSecret))
	}
	if strings.TrimSpace(codeVerifier) != "" {
		form.Set("code_verifier", strings.TrimSpace(codeVerifier))
	}
	form.Set("redirect_uri", redirectURI)
	form.Set("grant_type", "authorization_code")

	resp, err := sm.httpClient.PostForm("https://oauth2.googleapis.com/token", form)
	if err != nil {
		return "", "", "", fmt.Errorf("kết nối Google OAuth thất bại: %w", err)
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		return "", "", "", fmt.Errorf("Google OAuth trả lỗi (%d): %s", resp.StatusCode, string(body))
	}

	var tok struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		ExpiresIn    int    `json:"expires_in"`
	}
	if err := json.Unmarshal(body, &tok); err != nil {
		return "", "", "", err
	}

	sm.mu.Lock()
	sm.accessToken = tok.AccessToken
	sm.tokenExpiry = time.Now().Add(time.Duration(tok.ExpiresIn-60) * time.Second)
	sm.mu.Unlock()

	userEmail, _ := sm.fetchGoogleEmail(tok.AccessToken)
	return tok.RefreshToken, tok.AccessToken, userEmail, nil
}

func (sm *SyncManager) fetchGoogleEmail(accessToken string) (string, error) {
	req, err := http.NewRequest("GET", "https://www.googleapis.com/oauth2/v2/userinfo", nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	resp, err := sm.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	var info struct {
		Email string `json:"email"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&info)
	return info.Email, nil
}

func (sm *SyncManager) getAccessToken() (string, error) {
	cfg := sm.store.GetDriveConfig()
	if cfg.ClientID == "" || cfg.RefreshToken == "" {
		return "", errors.New("chưa cấu hình kết nối Google Drive")
	}

	sm.mu.Lock()
	if sm.accessToken != "" && time.Now().Before(sm.tokenExpiry) {
		tok := sm.accessToken
		sm.mu.Unlock()
		return tok, nil
	}
	sm.mu.Unlock()

	form := url.Values{}
	form.Set("client_id", cfg.ClientID)
	if strings.TrimSpace(cfg.ClientSecret) != "" {
		form.Set("client_secret", strings.TrimSpace(cfg.ClientSecret))
	}
	form.Set("refresh_token", cfg.RefreshToken)
	form.Set("grant_type", "refresh_token")

	resp, err := sm.httpClient.PostForm("https://oauth2.googleapis.com/token", form)
	if err != nil {
		return "", fmt.Errorf("làm mới token Drive thất bại: %w", err)
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("token Drive hết hiệu lực (%d): %s", resp.StatusCode, string(body))
	}

	var tok struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if err := json.Unmarshal(body, &tok); err != nil {
		return "", err
	}

	sm.mu.Lock()
	sm.accessToken = tok.AccessToken
	if tok.ExpiresIn <= 120 {
		tok.ExpiresIn = 3600
	}
	sm.tokenExpiry = time.Now().Add(time.Duration(tok.ExpiresIn-60) * time.Second)
	sm.mu.Unlock()

	return tok.AccessToken, nil
}

// EnsureVaultFolder finds or creates the shared photo folder on Google Drive.
func (sm *SyncManager) EnsureVaultFolder() (string, error) {
	token, err := sm.getAccessToken()
	if err != nil {
		return "", err
	}

	cfg := sm.store.GetDriveConfig()
	if cfg.FolderID != "" {
		// Verify folder still exists (with Shared Drives support)
		checkURL := fmt.Sprintf("https://www.googleapis.com/drive/v3/files/%s?supportsAllDrives=true&fields=id,name,trashed", url.PathEscape(cfg.FolderID))
		req, _ := http.NewRequest("GET", checkURL, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		resp, err := sm.httpClient.Do(req)
		if err == nil {
			var meta struct {
				ID      string `json:"id"`
				Name    string `json:"name"`
				Trashed bool   `json:"trashed"`
			}
			_ = json.NewDecoder(resp.Body).Decode(&meta)
			resp.Body.Close()
			if resp.StatusCode == http.StatusOK && meta.ID != "" && !meta.Trashed {
				if cfg.FolderName != meta.Name {
					_ = sm.store.UpdateDriveConfig(func(c *store.DriveConfig) {
						c.FolderName = meta.Name
					})
				}
				return meta.ID, nil
			}
		}
	}

	folderName := cfg.FolderName
	if strings.TrimSpace(folderName) == "" {
		folderName = defaultVaultFolderName
	}

	// Search by folder name (including Shared Drives)
	q := fmt.Sprintf("mimeType='application/vnd.google-apps.folder' and name='%s' and trashed=false", strings.ReplaceAll(folderName, "'", "\\'"))
	searchURL := "https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name)&q=" + url.QueryEscape(q)
	req, _ := http.NewRequest("GET", searchURL, nil)
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := sm.httpClient.Do(req)
	if err == nil {
		var list struct {
			Files []struct {
				ID   string `json:"id"`
				Name string `json:"name"`
			} `json:"files"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&list)
		resp.Body.Close()
		if len(list.Files) > 0 {
			foundID := list.Files[0].ID
			_ = sm.store.UpdateDriveConfig(func(c *store.DriveConfig) {
				c.FolderID = foundID
				c.FolderName = list.Files[0].Name
			})
			return foundID, nil
		}
	}

	// Create new folder on Drive
	payload, _ := json.Marshal(map[string]any{
		"name":     folderName,
		"mimeType": "application/vnd.google-apps.folder",
	})
	createReq, _ := http.NewRequest("POST", "https://www.googleapis.com/drive/v3/files?fields=id,name", bytes.NewReader(payload))
	createReq.Header.Set("Authorization", "Bearer "+token)
	createReq.Header.Set("Content-Type", "application/json")
	createResp, err := sm.httpClient.Do(createReq)
	if err != nil {
		return "", err
	}
	defer createResp.Body.Close()

	body, _ := io.ReadAll(createResp.Body)
	if createResp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("không thể tạo thư mục trên Google Drive (%d): %s", createResp.StatusCode, string(body))
	}
	var created struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	if err := json.Unmarshal(body, &created); err != nil {
		return "", err
	}

	_ = sm.store.UpdateDriveConfig(func(c *store.DriveConfig) {
		c.FolderID = created.ID
		c.FolderName = created.Name
	})
	return created.ID, nil
}

// BootstrapFromDrive pulls `_vault_state_db.json` AND scans all real photos inside the Google Drive folder on cold start.
func (sm *SyncManager) BootstrapFromDrive() error {
	if !sm.IsConfigured() {
		return nil
	}
	var token string
	var err error
	// Retry up to 3 times against transient network hiccups during container cold-start
	for attempt := 0; attempt < 3; attempt++ {
		token, err = sm.getAccessToken()
		if err == nil {
			break
		}
		time.Sleep(time.Duration(attempt+1) * 800 * time.Millisecond)
	}
	if err != nil {
		sm.setLastErr(err)
		return err
	}

	folderID, err := sm.EnsureVaultFolder()
	if err != nil {
		sm.setLastErr(err)
		return err
	}

	fileID, findErr := sm.findStateFileID(token, folderID)
	if findErr == nil && fileID != "" {
		raw, dlErr := sm.DownloadFile(fileID)
		if dlErr == nil {
			if restErr := sm.store.RestoreRemoteState(raw); restErr == nil {
				_ = sm.store.UpdateDriveConfig(func(c *store.DriveConfig) {
					c.StateFileID = fileID
					c.LastSyncAt = time.Now().UTC()
				})
			} else {
				sm.setLastErr(restErr)
			}
		} else {
			sm.setLastErr(dlErr)
		}
	}

	// ALWAYS scan the Google Drive folder for existing image files (even if _vault_state_db.json did not exist yet
	// or was stored on a Shared Drive!). This guarantees uploaded photos in Drive NEVER disappear after a restart!
	_, scanErr := sm.SyncExistingFolderImages()
	if scanErr != nil {
		sm.setLastErr(scanErr)
		return scanErr
	}

	// If no remote state file existed yet, push the newly hydrated state (including any discovered Drive images) now
	if fileID == "" {
		if snapshot, expErr := sm.store.ExportStateBytes(); expErr == nil {
			if pushErr := sm.PushStateToDrive(snapshot); pushErr != nil {
				sm.setLastErr(pushErr)
				return pushErr
			}
		}
	}

	sm.setLastErr(nil)
	return nil
}

// ExtractFolderID parses either a raw folder ID or a full Google Drive folder URL.
func ExtractFolderID(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if idx := strings.Index(s, "/folders/"); idx >= 0 {
		rest := s[idx+len("/folders/"):]
		if qIdx := strings.IndexAny(rest, "?/#&"); qIdx >= 0 {
			rest = rest[:qIdx]
		}
		return strings.TrimSpace(rest)
	}
	return s
}

type DriveImageEntry struct {
	ID           string
	Name         string
	MimeType     string
	SizeBytes    int64
	CreatedTime  time.Time
}

// SyncExistingFolderImages scans the connected Google Drive folder for existing images
// (including images uploaded directly via Google Drive app) and imports them into the 3D gallery!
func (sm *SyncManager) SyncExistingFolderImages() (int, error) {
	if !sm.IsConfigured() {
		return 0, nil
	}
	token, err := sm.getAccessToken()
	if err != nil {
		return 0, err
	}
	folderID, err := sm.EnsureVaultFolder()
	if err != nil {
		return 0, err
	}

	q := fmt.Sprintf("'%s' in parents and (mimeType contains 'image/' or fileExtension='heic' or fileExtension='heif' or fileExtension='avif' or fileExtension='webp' or fileExtension='jpg' or fileExtension='jpeg' or fileExtension='png') and name != '%s' and trashed=false", folderID, remoteStateFileName)

	type rawDriveFile struct {
		ID          string `json:"id"`
		Name        string `json:"name"`
		MimeType    string `json:"mimeType"`
		Size        string `json:"size"`
		CreatedTime string `json:"createdTime"`
	}
	var allFiles []rawDriveFile
	pageToken := ""

	for page := 0; page < 10; page++ {
		listURL := "https://www.googleapis.com/drive/v3/files?pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true&orderBy=createdTime desc&fields=nextPageToken,files(id,name,mimeType,size,createdTime)&q=" + url.QueryEscape(q)
		if pageToken != "" {
			listURL += "&pageToken=" + url.QueryEscape(pageToken)
		}
		req, _ := http.NewRequest("GET", listURL, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		resp, err := sm.httpClient.Do(req)
		if err != nil {
			return 0, err
		}

		if resp.StatusCode != http.StatusOK {
			body, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
			resp.Body.Close()
			return 0, fmt.Errorf("quét ảnh trong thư mục Drive lỗi (%d): %s", resp.StatusCode, string(body))
		}

		var parsed struct {
			NextPageToken string         `json:"nextPageToken"`
			Files         []rawDriveFile `json:"files"`
		}
		decErr := json.NewDecoder(resp.Body).Decode(&parsed)
		resp.Body.Close()
		if decErr != nil {
			return 0, decErr
		}
		allFiles = append(allFiles, parsed.Files...)
		if parsed.NextPageToken == "" {
			break
		}
		pageToken = parsed.NextPageToken
	}

	entries := make([]store.Photo, 0, len(allFiles))
	cfg := sm.store.GetDriveConfig()
	catName := strings.ToUpper(strings.TrimSpace(cfg.FolderName))
	if catName == "" {
		catName = "GOOGLE DRIVE · KHO CHUNG"
	}

	for _, f := range allFiles {
		created := time.Now().UTC()
		if t, err := time.Parse(time.RFC3339, f.CreatedTime); err == nil {
			created = t
		}
		cleanTitle := f.Name
		// Strip timestamp prefix `YYYYMMDD_HHMMSS_` automatically added during web upload so recovered titles look clean!
		if len(cleanTitle) > 16 && cleanTitle[8] == '_' && cleanTitle[15] == '_' {
			isDigits := true
			for idx, ch := range cleanTitle[:15] {
				if idx != 8 && (ch < '0' || ch > '9') {
					isDigits = false
					break
				}
			}
			if isDigits {
				cleanTitle = cleanTitle[16:]
			}
		}
		if dot := strings.LastIndex(cleanTitle, "."); dot > 0 {
			cleanTitle = cleanTitle[:dot]
		}
		cleanTitle = strings.ReplaceAll(cleanTitle, "_", " ")
		cleanTitle = strings.ReplaceAll(cleanTitle, "-", " ")
		if strings.TrimSpace(cleanTitle) == "" {
			cleanTitle = "Khoảnh khắc Drive"
		}

		mimeType := f.MimeType
		if mimeType == "" || mimeType == "application/octet-stream" {
			lowerName := strings.ToLower(f.Name)
			switch {
			case strings.HasSuffix(lowerName, ".heic"), strings.HasSuffix(lowerName, ".heif"):
				mimeType = "image/heic"
			case strings.HasSuffix(lowerName, ".avif"):
				mimeType = "image/avif"
			case strings.HasSuffix(lowerName, ".webp"):
				mimeType = "image/webp"
			case strings.HasSuffix(lowerName, ".png"):
				mimeType = "image/png"
			default:
				mimeType = "image/jpeg"
			}
		}

		entries = append(entries, store.Photo{
			ID:           "drv_" + f.ID,
			Title:        cleanTitle + ".",
			Subtitle:     "Lưu trữ trên Google Drive",
			Category:     catName,
			Description:  "Ảnh được đồng bộ và lưu trữ an toàn trên thư mục Google Drive chung.",
			FileName:     f.Name,
			MimeType:     mimeType,
			DriveFileID:  f.ID,
			UploaderID:   "gdrive",
			UploaderName: "Google Drive",
			CreatedAt:    created,
		})
	}

	added := sm.store.ImportDrivePhotos(entries)
	return added, nil
}

func (sm *SyncManager) findStateFileID(token, folderID string) (string, error) {
	q := fmt.Sprintf("'%s' in parents and name='%s' and trashed=false", folderID, remoteStateFileName)
	u := "https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,modifiedTime)&orderBy=modifiedTime desc&q=" + url.QueryEscape(q)
	req, _ := http.NewRequest("GET", u, nil)
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := sm.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return "", fmt.Errorf("find state file error (%d): %s", resp.StatusCode, string(body))
	}

	var res struct {
		Files []struct {
			ID string `json:"id"`
		} `json:"files"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&res); err != nil {
		return "", err
	}
	if len(res.Files) == 0 {
		return "", nil
	}
	return res.Files[0].ID, nil
}

// PushStateToDrive atomically syncs users + photo metadata JSON into the Admin's Google Drive folder.
func (sm *SyncManager) PushStateToDrive(snapshot []byte) error {
	if !sm.IsConfigured() {
		return nil
	}
	sm.syncMu.Lock()
	defer sm.syncMu.Unlock()

	token, err := sm.getAccessToken()
	if err != nil {
		sm.setLastErr(err)
		return err
	}
	folderID, err := sm.EnsureVaultFolder()
	if err != nil {
		sm.setLastErr(err)
		return err
	}

	cfg := sm.store.GetDriveConfig()
	fileID := cfg.StateFileID
	if fileID == "" {
		fileID, _ = sm.findStateFileID(token, folderID)
	}

	if fileID != "" {
		// Update existing state file content (with Shared Drives support!)
		patchURL := fmt.Sprintf("https://www.googleapis.com/upload/drive/v3/files/%s?uploadType=media&supportsAllDrives=true", url.PathEscape(fileID))
		req, _ := http.NewRequest("PATCH", patchURL, bytes.NewReader(snapshot))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		resp, err := sm.httpClient.Do(req)
		if err == nil {
			resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				_ = sm.store.UpdateDriveConfig(func(c *store.DriveConfig) {
					c.StateFileID = fileID
					c.LastSyncAt = time.Now().UTC()
				})
				sm.setLastErr(nil)
				return nil
			}
		}
	}

	// Create new state file via multipart upload
	createdID, err := sm.uploadMultipart(token, folderID, remoteStateFileName, "application/json", snapshot)
	if err != nil {
		sm.setLastErr(err)
		return err
	}
	_ = sm.store.UpdateDriveConfig(func(c *store.DriveConfig) {
		c.StateFileID = createdID
		c.LastSyncAt = time.Now().UTC()
	})
	sm.setLastErr(nil)
	return nil
}

// UploadPhoto uploads an image binary directly into the shared Google Drive folder.
func (sm *SyncManager) UploadPhoto(fileName, mimeType string, data []byte) (string, error) {
	if !sm.IsConfigured() {
		return "", nil
	}
	token, err := sm.getAccessToken()
	if err != nil {
		sm.setLastErr(err)
		return "", err
	}
	folderID, err := sm.EnsureVaultFolder()
	if err != nil {
		sm.setLastErr(err)
		return "", err
	}
	fileID, err := sm.uploadMultipart(token, folderID, fileName, mimeType, data)
	if err != nil {
		sm.setLastErr(err)
		return "", err
	}
	sm.setLastErr(nil)
	return fileID, nil
}

func (sm *SyncManager) uploadMultipart(token, folderID, fileName, mimeType string, data []byte) (string, error) {
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)

	metaHeader := make(textproto.MIMEHeader)
	metaHeader.Set("Content-Type", "application/json; charset=UTF-8")
	metaPart, err := writer.CreatePart(metaHeader)
	if err != nil {
		return "", err
	}
	metaJSON, _ := json.Marshal(map[string]any{
		"name":    fileName,
		"parents": []string{folderID},
	})
	_, _ = metaPart.Write(metaJSON)

	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	mediaHeader := make(textproto.MIMEHeader)
	mediaHeader.Set("Content-Type", mimeType)
	mediaPart, err := writer.CreatePart(mediaHeader)
	if err != nil {
		return "", err
	}
	_, _ = mediaPart.Write(data)
	_ = writer.Close()

	uploadURL := "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name"
	req, err := http.NewRequest("POST", uploadURL, &body)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "multipart/related; boundary="+writer.Boundary())

	resp, err := sm.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()

	respBytes, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("upload Google Drive lỗi (%d): %s", resp.StatusCode, string(respBytes))
	}

	var out struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(respBytes, &out); err != nil {
		return "", err
	}
	return out.ID, nil
}

// DownloadFile fetches raw file bytes from Google Drive (used for Disk/Memory Caching Proxy).
func (sm *SyncManager) DownloadFile(driveFileID string) ([]byte, error) {
	token, err := sm.getAccessToken()
	if err != nil {
		return nil, err
	}
	dlURL := fmt.Sprintf("https://www.googleapis.com/drive/v3/files/%s?supportsAllDrives=true&alt=media", url.PathEscape(driveFileID))
	req, err := http.NewRequest("GET", dlURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := sm.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		return nil, fmt.Errorf("tải file từ Google Drive lỗi (%d): %s", resp.StatusCode, string(msg))
	}
	return io.ReadAll(resp.Body)
}

// DeleteFile removes a photo from Google Drive when deleted on the web interface.
func (sm *SyncManager) DeleteFile(driveFileID string) error {
	if driveFileID == "" || !sm.IsConfigured() {
		return nil
	}
	token, err := sm.getAccessToken()
	if err != nil {
		return err
	}
	delURL := fmt.Sprintf("https://www.googleapis.com/drive/v3/files/%s?supportsAllDrives=true", url.PathEscape(driveFileID))
	req, _ := http.NewRequest("DELETE", delURL, nil)
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := sm.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	return nil
}
