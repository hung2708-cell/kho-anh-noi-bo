package server

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"internal-photo-vault/internal/gdrive"
	"internal-photo-vault/internal/store"
)

const sessionCookieName = "vault_session"

type AppServer struct {
	store      *store.VaultStore
	drive      *gdrive.SyncManager
	webFS      fs.FS
	oauthMu    sync.Mutex
	oauthState map[string]oauthPending
}

type oauthPending struct {
	ClientID     string
	ClientSecret string
	CodeVerifier string
	RedirectURI  string
	ExpiresAt    time.Time
}

func NewAppServer(vs *store.VaultStore, dm *gdrive.SyncManager, webFS fs.FS) *AppServer {
	return &AppServer{
		store:      vs,
		drive:      dm,
		webFS:      webFS,
		oauthState: make(map[string]oauthPending),
	}
}

func (s *AppServer) Routes() http.Handler {
	mux := http.NewServeMux()

	// Health check for Google Cloud Run
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"status":     "ok",
			"drive_sync": s.drive.IsConfigured(),
		})
	})

	// Auth endpoints
	mux.HandleFunc("POST /api/auth/login", s.handleLogin)
	mux.HandleFunc("POST /api/auth/register", s.handleRegister)
	mux.HandleFunc("POST /api/auth/logout", s.handleLogout)
	mux.HandleFunc("GET /api/auth/me", s.handleMe)

	// Photos endpoints (Protected)
	mux.HandleFunc("GET /api/photos", s.requireAuth(s.handleListPhotos))
	mux.HandleFunc("POST /api/photos/upload", s.requireAuth(s.handleUploadPhotos))
	mux.HandleFunc("PUT /api/photos/{id}", s.requireAuth(s.handleUpdatePhoto))
	mux.HandleFunc("DELETE /api/photos/{id}", s.requireAuth(s.handleDeletePhoto))
	mux.HandleFunc("GET /api/media/{id}", s.requireAuth(s.handleServeMedia))

	// Admin endpoints (Admin Role Required)
	mux.HandleFunc("GET /api/admin/users", s.requireAdmin(s.handleAdminListUsers))
	mux.HandleFunc("POST /api/admin/users", s.requireAdmin(s.handleAdminCreateUser))
	mux.HandleFunc("PATCH /api/admin/users/{id}", s.requireAdmin(s.handleAdminUpdateUser))
	mux.HandleFunc("DELETE /api/admin/users/{id}", s.requireAdmin(s.handleAdminDeleteUser))

	// Admin Google Drive OAuth2 & Sync management
	mux.HandleFunc("GET /api/admin/drive", s.requireAdmin(s.handleAdminDriveStatus))
	mux.HandleFunc("POST /api/admin/drive/config", s.requireAdmin(s.handleAdminDriveSaveConfig))
	mux.HandleFunc("POST /api/admin/drive/oauth-url", s.requireAdmin(s.handleAdminDriveOAuthURL))
	mux.HandleFunc("GET /api/admin/drive/callback", s.handleDriveOAuthCallback)
	mux.HandleFunc("POST /api/admin/drive/sync", s.requireAdmin(s.handleAdminDriveForceSync))

	// Static SPA Frontend
	fileServer := http.FileServer(http.FS(s.webFS))
	mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/")
		if path == "" {
			path = "index.html"
		}
		if path == "manifest.webmanifest" {
			w.Header().Set("Content-Type", "application/manifest+json; charset=utf-8")
		} else if path == "sw.js" {
			w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
			w.Header().Set("Cache-Control", "no-cache")
			w.Header().Set("Service-Worker-Allowed", "/")
		}
		if _, err := fs.Stat(s.webFS, path); err != nil {
			// Fallback to SPA root index.html
			r.URL.Path = "/"
		}
		fileServer.ServeHTTP(w, r)
	}))

	return withSecurityHeaders(mux)
}

func withSecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "SAMEORIGIN")
		w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, code int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]any{"error": msg})
}

func isHTTPS(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	return strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
}

func publicOrigin(r *http.Request) string {
	scheme := "http"
	if isHTTPS(r) {
		scheme = "https"
	}
	host := r.Header.Get("X-Forwarded-Host")
	if host == "" {
		host = r.Host
	}
	return scheme + "://" + host
}

func (s *AppServer) currentUser(r *http.Request) (store.PublicUser, error) {
	var token string
	if c, err := r.Cookie(sessionCookieName); err == nil && c.Value != "" {
		token = c.Value
	} else if auth := r.Header.Get("Authorization"); strings.HasPrefix(auth, "Bearer ") {
		token = strings.TrimPrefix(auth, "Bearer ")
	}
	if token == "" {
		return store.PublicUser{}, fmt.Errorf("chưa đăng nhập")
	}
	return s.store.VerifyToken(token)
}

func (s *AppServer) requireAuth(fn func(http.ResponseWriter, *http.Request, store.PublicUser)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u, err := s.currentUser(r)
		if err != nil {
			writeErr(w, http.StatusUnauthorized, err.Error())
			return
		}
		fn(w, r, u)
	}
}

func (s *AppServer) requireAdmin(fn func(http.ResponseWriter, *http.Request, store.PublicUser)) http.HandlerFunc {
	return s.requireAuth(func(w http.ResponseWriter, r *http.Request, u store.PublicUser) {
		if u.Role != store.RoleAdmin {
			writeErr(w, http.StatusForbidden, "chỉ Quản trị viên mới có quyền thực hiện thao tác này")
			return
		}
		fn(w, r, u)
	})
}

// --- Auth Handlers ---

func (s *AppServer) handleLogin(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 16384)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "dữ liệu gửi lên không hợp lệ")
		return
	}

	user, err := s.store.Authenticate(req.Email, req.Password)
	if err != nil {
		writeErr(w, http.StatusUnauthorized, err.Error())
		return
	}

	tok, err := s.store.SignToken(user, 90*24*time.Hour)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "không thể khởi tạo phiên đăng nhập")
		return
	}

	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    tok,
		Path:     "/",
		MaxAge:   int((90 * 24 * time.Hour).Seconds()),
		HttpOnly: true,
		Secure:   isHTTPS(r),
		SameSite: http.SameSiteLaxMode,
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"user":  user,
		"token": tok,
	})
}

func (s *AppServer) handleRegister(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Email       string `json:"email"`
		DisplayName string `json:"display_name"`
		Password    string `json:"password"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 16384)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "dữ liệu gửi lên không hợp lệ")
		return
	}

	user, err := s.store.RegisterPending(req.Email, req.DisplayName, req.Password)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"message": "Yêu cầu đăng ký đã được gửi! Tài khoản sẽ đăng nhập được ngay sau khi Quản trị viên xét duyệt.",
		"user":    user,
	})
}

func (s *AppServer) handleLogout(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   isHTTPS(r),
		SameSite: http.SameSiteLaxMode,
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *AppServer) handleMe(w http.ResponseWriter, r *http.Request) {
	u, err := s.currentUser(r)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"authenticated": false})
		return
	}

	// Sliding 90-day session renewal so active users never get logged out after leaving the app idle
	freshTok, _ := s.store.SignToken(u, 90*24*time.Hour)
	if freshTok != "" {
		http.SetCookie(w, &http.Cookie{
			Name:     sessionCookieName,
			Value:    freshTok,
			Path:     "/",
			MaxAge:   int((90 * 24 * time.Hour).Seconds()),
			HttpOnly: true,
			Secure:   isHTTPS(r),
			SameSite: http.SameSiteLaxMode,
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"authenticated": true,
		"user":          u,
		"token":         freshTok,
		"drive_ready":   s.drive.IsConfigured(),
	})
}

// --- Photo Handlers ---

type photoDTO struct {
	store.Photo
	ImageURL string `json:"image_url"`
	CanEdit  bool   `json:"can_edit"`
}

func toPhotoDTO(p store.Photo, u store.PublicUser) photoDTO {
	imgURL := "/api/media/" + p.ID
	if p.ExternalURL != "" && p.LocalFile == "" && p.DriveFileID == "" {
		imgURL = p.ExternalURL
	}
	return photoDTO{
		Photo:    p,
		ImageURL: imgURL,
		CanEdit:  u.Role == store.RoleAdmin || p.UploaderID == u.ID,
	}
}

func (s *AppServer) handleListPhotos(w http.ResponseWriter, r *http.Request, u store.PublicUser) {
	photos := s.store.ListPhotos()
	// Self-heal: if Drive is configured and current list only has built-in demo samples (or is empty), trigger an immediate Drive scan!
	if s.drive.IsConfigured() {
		onlySystem := true
		for _, p := range photos {
			if p.UploaderID != "system" {
				onlySystem = false
				break
			}
		}
		if onlySystem {
			if added, err := s.drive.SyncExistingFolderImages(); err == nil && added > 0 {
				photos = s.store.ListPhotos()
			}
		}
	}
	out := make([]photoDTO, 0, len(photos))
	for _, p := range photos {
		out = append(out, toPhotoDTO(p, u))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"photos":          out,
		"drive_ready":     s.drive.IsConfigured(),
		"drive_sync_err":  s.drive.LastSyncError(),
	})
}

func (s *AppServer) handleUploadPhotos(w http.ResponseWriter, r *http.Request, u store.PublicUser) {
	// Support up to 32 MB per multi-file upload request (Google Cloud Run standard HTTP/1 limit; HTTP/2 allows even larger)
	r.Body = http.MaxBytesReader(w, r.Body, 64<<20)
	if err := r.ParseMultipartForm(32 << 20); err != nil {
		writeErr(w, http.StatusBadRequest, "kích thước ảnh vượt quá giới hạn hoặc định dạng tải lên không hợp lệ")
		return
	}

	files := r.MultipartForm.File["photos"]
	if len(files) == 0 {
		files = r.MultipartForm.File["photo"]
	}
	if len(files) == 0 {
		writeErr(w, http.StatusBadRequest, "vui lòng chọn ít nhất 1 bức ảnh để tải lên")
		return
	}

	baseTitle := strings.TrimSpace(r.FormValue("title"))
	subtitle := strings.TrimSpace(r.FormValue("subtitle"))
	category := strings.TrimSpace(r.FormValue("category"))
	description := strings.TrimSpace(r.FormValue("description"))

	if category == "" {
		category = "KHO ẢNH CHUNG · NỘI BỘ"
	}

	uploaded := make([]photoDTO, 0, len(files))
	var driveWarnings []string

	for idx, fh := range files {
		f, err := fh.Open()
		if err != nil {
			continue
		}
		rawBytes, err := io.ReadAll(f)
		f.Close()
		if err != nil || len(rawBytes) == 0 {
			continue
		}

		detectedMime := http.DetectContentType(rawBytes)
		ext := strings.ToLower(filepath.Ext(fh.Filename))
		if !strings.HasPrefix(detectedMime, "image/") {
			// Allow HEIC/HEIF/AVIF from iPhone cameras
			if ext == ".heic" || ext == ".heif" {
				detectedMime = "image/heic"
			} else if ext == ".avif" {
				detectedMime = "image/avif"
			} else if ext == ".webp" {
				detectedMime = "image/webp"
			} else {
				writeErr(w, http.StatusBadRequest, fmt.Sprintf("tệp '%s' không phải là định dạng hình ảnh hợp lệ", fh.Filename))
				return
			}
		}
		if ext == "" {
			if exts, _ := mime.ExtensionsByType(detectedMime); len(exts) > 0 {
				ext = exts[0]
			} else {
				ext = ".jpg"
			}
		}

		photoID := fmt.Sprintf("img_%d_%s", time.Now().UnixMilli(), randomShortHex(4))
		localName := photoID + ext
		localPath := filepath.Join(s.store.MediaDir(), localName)
		if err := os.WriteFile(localPath, rawBytes, 0644); err != nil {
			writeErr(w, http.StatusInternalServerError, "không thể lưu bộ đệm ảnh trên máy chủ")
			return
		}

		title := baseTitle
		if title == "" {
			cleanBase := strings.TrimSuffix(fh.Filename, filepath.Ext(fh.Filename))
			cleanBase = strings.ReplaceAll(cleanBase, "_", " ")
			cleanBase = strings.ReplaceAll(cleanBase, "-", " ")
			if cleanBase == "" {
				cleanBase = "Khoảnh khắc mới"
			}
			title = cleanBase + "."
		} else if len(files) > 1 {
			title = fmt.Sprintf("%s #%d", baseTitle, idx+1)
		}

		sub := subtitle
		if sub == "" {
			sub = "Đăng bởi " + u.DisplayName
		}

		desc := description
		if desc == "" {
			desc = fmt.Sprintf("Ảnh kỷ niệm được chia sẻ vào kho chung bởi %s ngày %s.", u.DisplayName, time.Now().Format("02/01/2006"))
		}

		var driveFileID string
		if s.drive.IsConfigured() {
			driveName := fmt.Sprintf("%s_%s", time.Now().Format("20060102_150405"), sanitizeFileName(fh.Filename))
			fid, err := s.drive.UploadPhoto(driveName, detectedMime, rawBytes)
			if err != nil {
				driveWarnings = append(driveWarnings, err.Error())
			} else {
				driveFileID = fid
			}
		}

		saved, err := s.store.AddPhoto(store.Photo{
			ID:           photoID,
			Title:        title,
			Subtitle:     sub,
			Category:     strings.ToUpper(category),
			Description:  desc,
			FileName:     fh.Filename,
			MimeType:     detectedMime,
			SizeBytes:    int64(len(rawBytes)),
			DriveFileID:  driveFileID,
			LocalFile:    localName,
			UploaderID:   u.ID,
			UploaderName: u.DisplayName,
			CreatedAt:    time.Now().UTC(),
		})
		if err == nil {
			uploaded = append(uploaded, toPhotoDTO(saved, u))
		}
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"uploaded":       uploaded,
		"drive_synced":   s.drive.IsConfigured() && len(driveWarnings) == 0,
		"drive_warnings": driveWarnings,
	})
}

func (s *AppServer) handleUpdatePhoto(w http.ResponseWriter, r *http.Request, u store.PublicUser) {
	photoID := r.PathValue("id")
	var req struct {
		Title       string `json:"title"`
		Subtitle    string `json:"subtitle"`
		Category    string `json:"category"`
		Description string `json:"description"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 16384)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "dữ liệu không hợp lệ")
		return
	}

	updated, err := s.store.UpdatePhotoMeta(photoID, req.Title, req.Subtitle, req.Category, req.Description, u)
	if err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"photo": toPhotoDTO(updated, u),
	})
}

func (s *AppServer) handleDeletePhoto(w http.ResponseWriter, r *http.Request, u store.PublicUser) {
	photoID := r.PathValue("id")
	deleted, err := s.store.DeletePhoto(photoID, u)
	if err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	if deleted.DriveFileID != "" {
		go func(fid string) {
			_ = s.drive.DeleteFile(fid)
		}(deleted.DriveFileID)
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted_id": photoID})
}

// handleServeMedia streams the image from local disk cache first, or pulls & caches seamlessly from Google Drive.
func (s *AppServer) handleServeMedia(w http.ResponseWriter, r *http.Request, u store.PublicUser) {
	photoID := r.PathValue("id")
	p, ok := s.store.GetPhoto(photoID)
	if !ok {
		http.NotFound(w, r)
		return
	}

	if p.ExternalURL != "" && p.LocalFile == "" && p.DriveFileID == "" {
		http.Redirect(w, r, p.ExternalURL, http.StatusTemporaryRedirect)
		return
	}

	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	if p.MimeType != "" {
		w.Header().Set("Content-Type", p.MimeType)
	}

	if p.LocalFile != "" {
		localPath := filepath.Join(s.store.MediaDir(), p.LocalFile)
		if st, err := os.Stat(localPath); err == nil && st.Size() > 0 {
			http.ServeFile(w, r, localPath)
			return
		}
	}

	// On Cloud Run cold start, local cache may be empty -> pull from Google Drive & warm disk cache!
	if p.DriveFileID != "" && s.drive.IsConfigured() {
		raw, err := s.drive.DownloadFile(p.DriveFileID)
		if err != nil {
			writeErr(w, http.StatusBadGateway, "không thể tải ảnh từ Google Drive: "+err.Error())
			return
		}
		if p.LocalFile != "" {
			_ = os.WriteFile(filepath.Join(s.store.MediaDir(), p.LocalFile), raw, 0644)
		}
		if p.MimeType == "" {
			w.Header().Set("Content-Type", http.DetectContentType(raw))
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(raw)
		return
	}

	http.NotFound(w, r)
}

// --- Admin Users Management ---

func (s *AppServer) handleAdminListUsers(w http.ResponseWriter, r *http.Request, u store.PublicUser) {
	writeJSON(w, http.StatusOK, map[string]any{
		"users": s.store.ListUsers(),
	})
}

func (s *AppServer) handleAdminCreateUser(w http.ResponseWriter, r *http.Request, u store.PublicUser) {
	var req struct {
		Email       string         `json:"email"`
		DisplayName string         `json:"display_name"`
		Password    string         `json:"password"`
		Role        store.UserRole `json:"role"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 16384)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "dữ liệu không hợp lệ")
		return
	}
	created, err := s.store.AdminCreateUser(req.Email, req.DisplayName, req.Password, req.Role)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"user": created})
}

func (s *AppServer) handleAdminUpdateUser(w http.ResponseWriter, r *http.Request, u store.PublicUser) {
	targetID := r.PathValue("id")
	var req struct {
		Status   *store.UserStatus `json:"status,omitempty"`
		Role     *store.UserRole   `json:"role,omitempty"`
		Password string            `json:"password,omitempty"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 16384)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "dữ liệu không hợp lệ")
		return
	}
	if targetID == u.ID && req.Status != nil && *req.Status != store.StatusApproved {
		writeErr(w, http.StatusBadRequest, "không thể tự khóa tài khoản Quản trị viên của chính mình")
		return
	}
	updated, err := s.store.UpdateUserStatusOrPassword(targetID, req.Status, req.Role, req.Password)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": updated})
}

func (s *AppServer) handleAdminDeleteUser(w http.ResponseWriter, r *http.Request, u store.PublicUser) {
	targetID := r.PathValue("id")
	if err := s.store.DeleteUser(targetID, u.ID); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted_id": targetID})
}

// --- Admin Google Drive OAuth2 Integration ---

func (s *AppServer) handleAdminDriveStatus(w http.ResponseWriter, r *http.Request, u store.PublicUser) {
	cfg := s.store.GetDriveConfig()
	redirectURI := publicOrigin(r) + "/api/admin/drive/callback"
	folderURL := ""
	if cfg.FolderID != "" {
		folderURL = "https://drive.google.com/drive/folders/" + cfg.FolderID
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"connected":        s.drive.IsConfigured(),
		"client_id":        cfg.ClientID,
		"has_secret":       cfg.ClientSecret != "",
		"has_refresh":      cfg.RefreshToken != "",
		"folder_id":        cfg.FolderID,
		"folder_name":      cfg.FolderName,
		"folder_url":       folderURL,
		"connected_email":  cfg.ConnectedEmail,
		"last_sync_at":     cfg.LastSyncAt,
		"last_sync_error":  s.drive.LastSyncError(),
		"redirect_uri":     redirectURI,
	})
}

func (s *AppServer) handleAdminDriveSaveConfig(w http.ResponseWriter, r *http.Request, u store.PublicUser) {
	var req struct {
		ClientID     string `json:"client_id"`
		ClientSecret string `json:"client_secret"`
		RefreshToken string `json:"refresh_token"`
		FolderID     string `json:"folder_id"`
		FolderName   string `json:"folder_name"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 16384)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "dữ liệu không hợp lệ")
		return
	}

	_ = s.store.UpdateDriveConfig(func(c *store.DriveConfig) {
		if strings.TrimSpace(req.ClientID) != "" {
			c.ClientID = strings.TrimSpace(req.ClientID)
		}
		if strings.TrimSpace(req.ClientSecret) != "" {
			c.ClientSecret = strings.TrimSpace(req.ClientSecret)
		}
		if strings.TrimSpace(req.RefreshToken) != "" {
			c.RefreshToken = strings.TrimSpace(req.RefreshToken)
		}
		if strings.TrimSpace(req.FolderID) != "" {
			c.FolderID = gdrive.ExtractFolderID(req.FolderID)
		}
		if strings.TrimSpace(req.FolderName) != "" {
			c.FolderName = strings.TrimSpace(req.FolderName)
		}
	})

	var syncErr string
	var imported int
	if s.drive.IsConfigured() {
		imported, _ = s.drive.SyncExistingFolderImages()
		if snapshot, err := s.store.ExportStateBytes(); err == nil {
			if err := s.drive.PushStateToDrive(snapshot); err != nil {
				syncErr = err.Error()
			}
		}
	}

	cfg := s.store.GetDriveConfig()
	writeJSON(w, http.StatusOK, map[string]any{
		"connected":              s.drive.IsConfigured(),
		"folder_id":              cfg.FolderID,
		"imported_photos":        imported,
		"sync_error":             syncErr,
		"refresh_token_env_hint": cfg.RefreshToken,
	})
}

func (s *AppServer) handleAdminDriveOAuthURL(w http.ResponseWriter, r *http.Request, u store.PublicUser) {
	var req struct {
		ClientID     string `json:"client_id"`
		ClientSecret string `json:"client_secret"`
		FolderName   string `json:"folder_name"`
		FolderID     string `json:"folder_id"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 16384)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "dữ liệu không hợp lệ")
		return
	}

	cfg := s.store.GetDriveConfig()
	clientID := strings.TrimSpace(req.ClientID)
	if clientID == "" {
		clientID = cfg.ClientID
	}
	if clientID == "" {
		clientID = store.DefaultGoogleClientID
	}
	clientSecret := strings.TrimSpace(req.ClientSecret)
	if clientSecret == "" {
		clientSecret = cfg.ClientSecret
	}

	_ = s.store.UpdateDriveConfig(func(c *store.DriveConfig) {
		c.ClientID = clientID
		if clientSecret != "" {
			c.ClientSecret = clientSecret
		}
		if strings.TrimSpace(req.FolderName) != "" {
			c.FolderName = strings.TrimSpace(req.FolderName)
		}
		if strings.TrimSpace(req.FolderID) != "" {
			c.FolderID = gdrive.ExtractFolderID(req.FolderID)
		}
	})

	redirectURI := publicOrigin(r) + "/api/admin/drive/callback"
	nonce := randomShortHex(16)
	verifier := randomShortHex(32)

	s.oauthMu.Lock()
	s.oauthState[nonce] = oauthPending{
		ClientID:     clientID,
		ClientSecret: clientSecret,
		CodeVerifier: verifier,
		RedirectURI:  redirectURI,
		ExpiresAt:    time.Now().Add(15 * time.Minute),
	}
	s.oauthMu.Unlock()

	authURL := s.drive.BuildAuthURL(clientID, redirectURI, nonce, verifier)
	writeJSON(w, http.StatusOK, map[string]any{
		"auth_url":     authURL,
		"redirect_uri": redirectURI,
	})
}

func (s *AppServer) handleDriveOAuthCallback(w http.ResponseWriter, r *http.Request) {
	stateNonce := r.URL.Query().Get("state")
	code := r.URL.Query().Get("code")
	errParam := r.URL.Query().Get("error")

	if errParam != "" {
		http.Redirect(w, r, "/?drive_oauth=error&reason="+errParam, http.StatusFound)
		return
	}

	s.oauthMu.Lock()
	pending, ok := s.oauthState[stateNonce]
	delete(s.oauthState, stateNonce)
	s.oauthMu.Unlock()

	if !ok || time.Now().After(pending.ExpiresAt) {
		http.Redirect(w, r, "/?drive_oauth=expired", http.StatusFound)
		return
	}

	refreshTok, _, email, err := s.drive.ExchangeCode(pending.ClientID, pending.ClientSecret, code, pending.RedirectURI, pending.CodeVerifier)
	if err != nil {
		reason := "exchange_failed"
		if strings.Contains(err.Error(), "client_secret is missing") {
			reason = "need_client_secret"
		}
		http.Redirect(w, r, "/?drive_oauth="+reason, http.StatusFound)
		return
	}

	_ = s.store.UpdateDriveConfig(func(c *store.DriveConfig) {
		c.ClientID = pending.ClientID
		c.ClientSecret = pending.ClientSecret
		if refreshTok != "" {
			c.RefreshToken = refreshTok
		}
		if email != "" {
			c.ConnectedEmail = email
		}
	})

	// Ensure shared folder, import existing Drive photos & sync state immediately
	_, _ = s.drive.SyncExistingFolderImages()
	if snapshot, err := s.store.ExportStateBytes(); err == nil {
		_ = s.drive.PushStateToDrive(snapshot)
	}

	http.Redirect(w, r, "/?drive_oauth=connected", http.StatusFound)
}

func (s *AppServer) handleAdminDriveForceSync(w http.ResponseWriter, r *http.Request, u store.PublicUser) {
	if !s.drive.IsConfigured() {
		writeErr(w, http.StatusBadRequest, "chưa kết nối Google Drive")
		return
	}
	imported, _ := s.drive.SyncExistingFolderImages()
	snapshot, err := s.store.ExportStateBytes()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := s.drive.PushStateToDrive(snapshot); err != nil {
		writeErr(w, http.StatusBadGateway, "đồng bộ Google Drive lỗi: "+err.Error())
		return
	}
	cfg := s.store.GetDriveConfig()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":              true,
		"imported_photos": imported,
		"folder_id":       cfg.FolderID,
		"folder_name":     cfg.FolderName,
		"last_sync_at":    cfg.LastSyncAt,
		"refresh_token":   cfg.RefreshToken,
	})
}

func randomShortHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func sanitizeFileName(name string) string {
	var b strings.Builder
	for _, r := range name {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '-' || r == '_' {
			b.WriteRune(r)
		} else {
			b.WriteRune('_')
		}
	}
	res := b.String()
	if res == "" {
		return "photo.jpg"
	}
	return res
}
