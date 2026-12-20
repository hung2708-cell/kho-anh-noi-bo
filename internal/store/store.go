package store

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

type UserRole string

const (
	RoleAdmin  UserRole = "admin"
	RoleMember UserRole = "member"
)

type UserStatus string

const (
	StatusApproved UserStatus = "approved"
	StatusPending  UserStatus = "pending"
	StatusDisabled UserStatus = "disabled"
)

type User struct {
	ID           string     `json:"id"`
	Email        string     `json:"email"`
	DisplayName  string     `json:"display_name"`
	PasswordSalt string     `json:"password_salt"`
	PasswordHash string     `json:"password_hash"`
	Role         UserRole   `json:"role"`
	Status       UserStatus `json:"status"`
	CreatedAt    time.Time  `json:"created_at"`
	ApprovedAt   *time.Time `json:"approved_at,omitempty"`
}

func deterministicID(prefix, seed string) string {
	sum := sha256.Sum256([]byte("photo-vault-id-v1:" + strings.ToLower(strings.TrimSpace(seed))))
	return prefix + hex.EncodeToString(sum[:8])
}

func deriveFallbackJWTSecret() string {
	// Derive a stable HMAC key across container cold-starts even if JWT_SECRET env var was omitted on Render Dashboard!
	parts := []string{
		strings.TrimSpace(os.Getenv("GOOGLE_REFRESH_TOKEN")),
		strings.TrimSpace(os.Getenv("GOOGLE_CLIENT_SECRET")),
		strings.TrimSpace(os.Getenv("ADMIN_PASSWORD")),
		strings.ToLower(strings.TrimSpace(os.Getenv("ADMIN_EMAIL"))),
		strings.TrimSpace(os.Getenv("GOOGLE_DRIVE_FOLDER_ID")),
		DefaultGoogleClientID,
	}
	sum := sha256.Sum256([]byte("kho-anh-noi-bo-jwt-v2:" + strings.Join(parts, "|")))
	return hex.EncodeToString(sum[:])
}

type PublicUser struct {
	ID          string     `json:"id"`
	Email       string     `json:"email"`
	DisplayName string     `json:"display_name"`
	Role        UserRole   `json:"role"`
	Status      UserStatus `json:"status"`
	CreatedAt   time.Time  `json:"created_at"`
	ApprovedAt  *time.Time `json:"approved_at,omitempty"`
}

func (u User) Public() PublicUser {
	return PublicUser{
		ID:          u.ID,
		Email:       u.Email,
		DisplayName: u.DisplayName,
		Role:        u.Role,
		Status:      u.Status,
		CreatedAt:   u.CreatedAt,
		ApprovedAt:  u.ApprovedAt,
	}
}

type Photo struct {
	ID           string    `json:"id"`
	Title        string    `json:"title"`
	Subtitle     string    `json:"subtitle"`
	Category     string    `json:"category"`
	Description  string    `json:"description"`
	FileName     string    `json:"file_name"`
	MimeType     string    `json:"mime_type"`
	SizeBytes    int64     `json:"size_bytes"`
	DriveFileID  string    `json:"drive_file_id,omitempty"`
	LocalFile    string    `json:"local_file,omitempty"`
	ExternalURL  string    `json:"external_url,omitempty"`
	UploaderID   string    `json:"uploader_id"`
	UploaderName string    `json:"uploader_name"`
	CreatedAt    time.Time `json:"created_at"`
}

type DriveConfig struct {
	ClientID       string    `json:"client_id,omitempty"`
	ClientSecret   string    `json:"client_secret,omitempty"`
	RefreshToken   string    `json:"refresh_token,omitempty"`
	FolderID       string    `json:"folder_id,omitempty"`
	FolderName     string    `json:"folder_name,omitempty"`
	StateFileID    string    `json:"state_file_id,omitempty"`
	ConnectedEmail string    `json:"connected_email,omitempty"`
	LastSyncAt     time.Time `json:"last_sync_at,omitempty"`
}

type VaultState struct {
	Version     int         `json:"version"`
	UpdatedAt   time.Time   `json:"updated_at"`
	JWTSecret   string      `json:"jwt_secret"`
	Users       []User      `json:"users"`
	Photos      []Photo     `json:"photos"`
	Drive       DriveConfig `json:"drive"`
}

type SyncCallback func(stateSnapshot []byte) error

type VaultStore struct {
	mu           sync.RWMutex
	dataDir      string
	statePath    string
	mediaDir     string
	state        VaultState
	syncCallback SyncCallback
}

func NewVaultStore(dataDir string) (*VaultStore, error) {
	mediaDir := filepath.Join(dataDir, "media")
	if err := os.MkdirAll(mediaDir, 0755); err != nil {
		return nil, fmt.Errorf("create media dir: %w", err)
	}
	vs := &VaultStore{
		dataDir:   dataDir,
		statePath: filepath.Join(dataDir, "vault-state.json"),
		mediaDir:  mediaDir,
	}
	if err := vs.loadOrInit(); err != nil {
		return nil, err
	}
	return vs, nil
}

func (vs *VaultStore) MediaDir() string {
	return vs.mediaDir
}

func (vs *VaultStore) SetSyncCallback(cb SyncCallback) {
	vs.mu.Lock()
	defer vs.mu.Unlock()
	vs.syncCallback = cb
}

func randomHex(nBytes int) string {
	b := make([]byte, nBytes)
	if _, err := rand.Read(b); err != nil {
		h := sha256.Sum256([]byte(fmt.Sprintf("%d", time.Now().UnixNano())))
		return hex.EncodeToString(h[:nBytes])
	}
	return hex.EncodeToString(b)
}

func hashPassword(password, saltHex string) string {
	// Iterative PBKDF-like SHA-256 HMAC hardening (32,768 rounds) using pure stdlib crypto
	salt, _ := hex.DecodeString(saltHex)
	mac := hmac.New(sha256.New, salt)
	mac.Write([]byte(password))
	digest := mac.Sum(nil)
	for i := 0; i < 32768; i++ {
		h := sha256.New()
		h.Write(digest)
		h.Write(salt)
		digest = h.Sum(nil)
	}
	return hex.EncodeToString(digest)
}

func verifyPassword(password, saltHex, expectedHashHex string) bool {
	actual := hashPassword(password, saltHex)
	if len(actual) != len(expectedHashHex) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(actual), []byte(expectedHashHex)) == 1
}

func (vs *VaultStore) loadOrInit() error {
	vs.mu.Lock()
	defer vs.mu.Unlock()

	raw, err := os.ReadFile(vs.statePath)
	if err == nil && len(raw) > 0 {
		var loaded VaultState
		if err := json.Unmarshal(raw, &loaded); err == nil {
			vs.state = loaded
			vs.applyEnvOverridesLocked()
			vs.ensureAdminLocked()
			return vs.saveLocalLocked()
		}
	}

	secret := strings.TrimSpace(os.Getenv("JWT_SECRET"))
	if secret == "" {
		secret = deriveFallbackJWTSecret()
	}

	vs.state = VaultState{
		Version:   1,
		UpdatedAt: time.Now().UTC(),
		JWTSecret: secret,
		Users:     []User{},
		Photos:    defaultShowcasePhotos(),
	}
	vs.applyEnvOverridesLocked()
	vs.ensureAdminLocked()
	return vs.saveLocalLocked()
}

const (
	DefaultGoogleClientID      = "669917797336-mess3baqau6kk2hhcsgsihc4vloqmivt.apps.googleusercontent.com"
	DefaultGoogleDriveFolderID = "1wcMZviDMdsSnRBg23dN70rhCDzLJJ1We"
	DefaultGoogleDriveFolder   = "💋 KISS HN NEW 💋"
)

func (vs *VaultStore) applyEnvOverridesLocked() {
	if v := strings.TrimSpace(os.Getenv("JWT_SECRET")); v != "" {
		vs.state.JWTSecret = v
	} else if strings.TrimSpace(vs.state.JWTSecret) == "" {
		vs.state.JWTSecret = deriveFallbackJWTSecret()
	}
	if v := strings.TrimSpace(os.Getenv("GOOGLE_CLIENT_ID")); v != "" {
		vs.state.Drive.ClientID = v
	} else if vs.state.Drive.ClientID == "" {
		vs.state.Drive.ClientID = DefaultGoogleClientID
	}
	if v := strings.TrimSpace(os.Getenv("GOOGLE_CLIENT_SECRET")); v != "" {
		vs.state.Drive.ClientSecret = v
	}
	if v := strings.TrimSpace(os.Getenv("GOOGLE_REFRESH_TOKEN")); v != "" {
		vs.state.Drive.RefreshToken = v
	}
	if v := strings.TrimSpace(os.Getenv("GOOGLE_DRIVE_FOLDER_ID")); v != "" {
		vs.state.Drive.FolderID = v
	} else if vs.state.Drive.FolderID == "" {
		vs.state.Drive.FolderID = DefaultGoogleDriveFolderID
	}
	if vs.state.Drive.FolderName == "" {
		vs.state.Drive.FolderName = DefaultGoogleDriveFolder
	}
}

func (vs *VaultStore) ensureAdminLocked() {
	adminEmail := strings.ToLower(strings.TrimSpace(os.Getenv("ADMIN_EMAIL")))
	if adminEmail == "" {
		adminEmail = "admin@noibo.local"
	}
	adminPass := os.Getenv("ADMIN_PASSWORD")
	if adminPass == "" {
		adminPass = "Admin@123456"
	}
	adminName := strings.TrimSpace(os.Getenv("ADMIN_NAME"))
	if adminName == "" {
		adminName = "Quản trị viên (Admin)"
	}

	hasAdmin := false
	for i := range vs.state.Users {
		if vs.state.Users[i].Role == RoleAdmin && vs.state.Users[i].Status == StatusApproved {
			hasAdmin = true
			break
		}
	}
	if hasAdmin {
		return
	}

	now := time.Now().UTC()
	salt := randomHex(16)
	vs.state.Users = append(vs.state.Users, User{
		ID:           deterministicID("usr_", adminEmail),
		Email:        adminEmail,
		DisplayName:  adminName,
		PasswordSalt: salt,
		PasswordHash: hashPassword(adminPass, salt),
		Role:         RoleAdmin,
		Status:       StatusApproved,
		CreatedAt:    now,
		ApprovedAt:   &now,
	})
}

func (vs *VaultStore) RestoreRemoteState(raw []byte) error {
	var remote VaultState
	if err := json.Unmarshal(raw, &remote); err != nil {
		return fmt.Errorf("invalid remote state json: %w", err)
	}
	vs.mu.Lock()
	defer vs.mu.Unlock()

	// Preserve env-configured credentials while restoring users & photos from Google Drive
	localDrive := vs.state.Drive
	envSecret := strings.TrimSpace(os.Getenv("JWT_SECRET"))
	vs.state = remote
	if envSecret != "" {
		vs.state.JWTSecret = envSecret
	} else if strings.TrimSpace(vs.state.JWTSecret) == "" {
		vs.state.JWTSecret = deriveFallbackJWTSecret()
	}
	if localDrive.ClientID != "" {
		vs.state.Drive.ClientID = localDrive.ClientID
	}
	if localDrive.ClientSecret != "" {
		vs.state.Drive.ClientSecret = localDrive.ClientSecret
	}
	if localDrive.RefreshToken != "" {
		vs.state.Drive.RefreshToken = localDrive.RefreshToken
	}
	if localDrive.FolderID != "" {
		vs.state.Drive.FolderID = localDrive.FolderID
	}
	vs.ensureAdminLocked()
	return vs.saveLocalLocked()
}

func (vs *VaultStore) saveLocalLocked() error {
	vs.state.UpdatedAt = time.Now().UTC()
	data, err := json.MarshalIndent(vs.state, "", "  ")
	if err != nil {
		return err
	}
	tmpPath := vs.statePath + ".tmp"
	if err := os.WriteFile(tmpPath, data, 0600); err != nil {
		return err
	}
	return os.Rename(tmpPath, vs.statePath)
}

func (vs *VaultStore) persistAndTriggerSyncLocked() error {
	vs.state.Version++
	if err := vs.saveLocalLocked(); err != nil {
		return err
	}
	cb := vs.syncCallback
	if cb != nil {
		snapshot, err := json.MarshalIndent(vs.state, "", "  ")
		if err == nil {
			// Wait up to 4.5s synchronously so serverless/Render containers flush state to Google Drive
			// before any idle spin-down, while still avoiding UI freezes on slow networks.
			done := make(chan struct{})
			go func(payload []byte) {
				_ = cb(payload)
				close(done)
			}(snapshot)
			select {
			case <-done:
			case <-time.After(4500 * time.Millisecond):
			}
		}
	}
	return nil
}

func (vs *VaultStore) ExportStateBytes() ([]byte, error) {
	vs.mu.RLock()
	defer vs.mu.RUnlock()
	return json.MarshalIndent(vs.state, "", "  ")
}

// --- Authentication & Users ---

func (vs *VaultStore) Authenticate(email, password string) (PublicUser, error) {
	normEmail := strings.ToLower(strings.TrimSpace(email))
	vs.mu.RLock()
	defer vs.mu.RUnlock()

	for _, u := range vs.state.Users {
		if strings.ToLower(u.Email) == normEmail {
			if !verifyPassword(password, u.PasswordSalt, u.PasswordHash) {
				return PublicUser{}, errors.New("email hoặc mật khẩu không chính xác")
			}
			if u.Status == StatusPending {
				return PublicUser{}, errors.New("tài khoản đang chờ Quản trị viên xét duyệt")
			}
			if u.Status == StatusDisabled {
				return PublicUser{}, errors.New("tài khoản đã bị tạm khóa bởi Quản trị viên")
			}
			return u.Public(), nil
		}
	}
	return PublicUser{}, errors.New("email hoặc mật khẩu không chính xác")
}

func (vs *VaultStore) RegisterPending(email, displayName, password string) (PublicUser, error) {
	normEmail := strings.ToLower(strings.TrimSpace(email))
	name := strings.TrimSpace(displayName)
	if normEmail == "" || !strings.Contains(normEmail, "@") {
		return PublicUser{}, errors.New("vui lòng nhập địa chỉ email hợp lệ")
	}
	if len(password) < 6 {
		return PublicUser{}, errors.New("mật khẩu phải có ít nhất 6 ký tự")
	}
	if name == "" {
		name = strings.Split(normEmail, "@")[0]
	}

	vs.mu.Lock()
	defer vs.mu.Unlock()

	for _, u := range vs.state.Users {
		if strings.ToLower(u.Email) == normEmail {
			return PublicUser{}, errors.New("email này đã tồn tại trong hệ thống")
		}
	}

	salt := randomHex(16)
	user := User{
		ID:           "usr_" + randomHex(8),
		Email:        normEmail,
		DisplayName:  name,
		PasswordSalt: salt,
		PasswordHash: hashPassword(password, salt),
		Role:         RoleMember,
		Status:       StatusPending,
		CreatedAt:    time.Now().UTC(),
	}
	vs.state.Users = append(vs.state.Users, user)
	if err := vs.persistAndTriggerSyncLocked(); err != nil {
		return PublicUser{}, err
	}
	return user.Public(), nil
}

func (vs *VaultStore) AdminCreateUser(email, displayName, password string, role UserRole) (PublicUser, error) {
	normEmail := strings.ToLower(strings.TrimSpace(email))
	name := strings.TrimSpace(displayName)
	if normEmail == "" || !strings.Contains(normEmail, "@") {
		return PublicUser{}, errors.New("email không hợp lệ")
	}
	if len(password) < 6 {
		return PublicUser{}, errors.New("mật khẩu phải có ít nhất 6 ký tự")
	}
	if name == "" {
		name = strings.Split(normEmail, "@")[0]
	}
	if role != RoleAdmin && role != RoleMember {
		role = RoleMember
	}

	vs.mu.Lock()
	defer vs.mu.Unlock()

	for _, u := range vs.state.Users {
		if strings.ToLower(u.Email) == normEmail {
			return PublicUser{}, errors.New("email này đã được đăng ký")
		}
	}

	now := time.Now().UTC()
	salt := randomHex(16)
	user := User{
		ID:           "usr_" + randomHex(8),
		Email:        normEmail,
		DisplayName:  name,
		PasswordSalt: salt,
		PasswordHash: hashPassword(password, salt),
		Role:         role,
		Status:       StatusApproved,
		CreatedAt:    now,
		ApprovedAt:   &now,
	}
	vs.state.Users = append(vs.state.Users, user)
	if err := vs.persistAndTriggerSyncLocked(); err != nil {
		return PublicUser{}, err
	}
	return user.Public(), nil
}

func (vs *VaultStore) UpdateUserStatusOrPassword(userID string, status *UserStatus, role *UserRole, newPassword string) (PublicUser, error) {
	vs.mu.Lock()
	defer vs.mu.Unlock()

	for i := range vs.state.Users {
		if vs.state.Users[i].ID == userID {
			if status != nil {
				vs.state.Users[i].Status = *status
				if *status == StatusApproved && vs.state.Users[i].ApprovedAt == nil {
					now := time.Now().UTC()
					vs.state.Users[i].ApprovedAt = &now
				}
			}
			if role != nil && (*role == RoleAdmin || *role == RoleMember) {
				vs.state.Users[i].Role = *role
			}
			if strings.TrimSpace(newPassword) != "" {
				if len(newPassword) < 6 {
					return PublicUser{}, errors.New("mật khẩu mới phải từ 6 ký tự")
				}
				salt := randomHex(16)
				vs.state.Users[i].PasswordSalt = salt
				vs.state.Users[i].PasswordHash = hashPassword(newPassword, salt)
			}
			if err := vs.persistAndTriggerSyncLocked(); err != nil {
				return PublicUser{}, err
			}
			return vs.state.Users[i].Public(), nil
		}
	}
	return PublicUser{}, errors.New("không tìm thấy tài khoản")
}

func (vs *VaultStore) DeleteUser(userID, requesterID string) error {
	if userID == requesterID {
		return errors.New("không thể tự xóa tài khoản quản trị đang đăng nhập")
	}
	vs.mu.Lock()
	defer vs.mu.Unlock()

	for i, u := range vs.state.Users {
		if u.ID == userID {
			vs.state.Users = append(vs.state.Users[:i], vs.state.Users[i+1:]...)
			return vs.persistAndTriggerSyncLocked()
		}
	}
	return errors.New("không tìm thấy tài khoản")
}

func (vs *VaultStore) GetUserByID(userID string) (PublicUser, bool) {
	vs.mu.RLock()
	defer vs.mu.RUnlock()
	for _, u := range vs.state.Users {
		if u.ID == userID {
			return u.Public(), true
		}
	}
	return PublicUser{}, false
}

func (vs *VaultStore) GetUserByEmail(email string) (PublicUser, bool) {
	norm := strings.ToLower(strings.TrimSpace(email))
	if norm == "" {
		return PublicUser{}, false
	}
	vs.mu.RLock()
	defer vs.mu.RUnlock()
	for _, u := range vs.state.Users {
		if strings.ToLower(u.Email) == norm {
			return u.Public(), true
		}
	}
	return PublicUser{}, false
}

func (vs *VaultStore) ListUsers() []PublicUser {
	vs.mu.RLock()
	defer vs.mu.RUnlock()

	out := make([]PublicUser, 0, len(vs.state.Users))
	for _, u := range vs.state.Users {
		out = append(out, u.Public())
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Status != out[j].Status {
			if out[i].Status == StatusPending {
				return true
			}
			if out[j].Status == StatusPending {
				return false
			}
		}
		return out[i].CreatedAt.After(out[j].CreatedAt)
	})
	return out
}

// --- JWT Token Signing (HMAC-SHA256) ---

type TokenClaims struct {
	UserID string   `json:"uid"`
	Email  string   `json:"email"`
	Role   UserRole `json:"role"`
	Exp    int64    `json:"exp"`
}

func (vs *VaultStore) SignToken(u PublicUser, ttl time.Duration) (string, error) {
	vs.mu.RLock()
	secret := vs.state.JWTSecret
	vs.mu.RUnlock()

	header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	claimsBytes, err := json.Marshal(TokenClaims{
		UserID: u.ID,
		Email:  u.Email,
		Role:   u.Role,
		Exp:    time.Now().Add(ttl).Unix(),
	})
	if err != nil {
		return "", err
	}
	payload := base64.RawURLEncoding.EncodeToString(claimsBytes)
	signingInput := header + "." + payload
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(signingInput))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return signingInput + "." + sig, nil
}

func (vs *VaultStore) VerifyToken(token string) (PublicUser, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return PublicUser{}, errors.New("token không hợp lệ")
	}

	vs.mu.RLock()
	primarySecret := vs.state.JWTSecret
	vs.mu.RUnlock()
	fallbackSecret := deriveFallbackJWTSecret()

	signingInput := parts[0] + "." + parts[1]
	verifyWith := func(sec string) bool {
		if sec == "" {
			return false
		}
		mac := hmac.New(sha256.New, []byte(sec))
		mac.Write([]byte(signingInput))
		expectedSig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
		return subtle.ConstantTimeCompare([]byte(parts[2]), []byte(expectedSig)) == 1
	}

	if !verifyWith(primarySecret) && !verifyWith(fallbackSecret) {
		return PublicUser{}, errors.New("chữ ký token không hợp lệ")
	}

	claimsJSON, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return PublicUser{}, errors.New("dữ liệu token lỗi")
	}
	var claims TokenClaims
	if err := json.Unmarshal(claimsJSON, &claims); err != nil {
		return PublicUser{}, errors.New("cấu trúc token lỗi")
	}
	if time.Now().Unix() > claims.Exp {
		return PublicUser{}, errors.New("phiên đăng nhập đã hết hạn")
	}

	u, ok := vs.GetUserByID(claims.UserID)
	if !ok && claims.Email != "" {
		// Fallback lookup by Email in case container cold-started and regenerated admin UserID!
		u, ok = vs.GetUserByEmail(claims.Email)
	}
	if !ok || u.Status != StatusApproved {
		return PublicUser{}, errors.New("tài khoản không còn hiệu lực")
	}
	return u, nil
}

// --- Photos Management ---

func (vs *VaultStore) ListPhotos() []Photo {
	vs.mu.RLock()
	defer vs.mu.RUnlock()

	out := make([]Photo, len(vs.state.Photos))
	copy(out, vs.state.Photos)
	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAt.After(out[j].CreatedAt)
	})
	return out
}

func (vs *VaultStore) GetPhoto(photoID string) (Photo, bool) {
	vs.mu.RLock()
	defer vs.mu.RUnlock()
	for _, p := range vs.state.Photos {
		if p.ID == photoID {
			return p, true
		}
	}
	return Photo{}, false
}

func (vs *VaultStore) AddPhoto(p Photo) (Photo, error) {
	vs.mu.Lock()
	defer vs.mu.Unlock()

	if p.ID == "" {
		p.ID = "img_" + randomHex(8)
	}
	if p.CreatedAt.IsZero() {
		p.CreatedAt = time.Now().UTC()
	}
	// Automatically clear built-in Unsplash demo showcase photos as soon as the first real user photo is uploaded
	filtered := make([]Photo, 0, len(vs.state.Photos)+1)
	filtered = append(filtered, p)
	for _, existing := range vs.state.Photos {
		if existing.UploaderID != "system" {
			filtered = append(filtered, existing)
		}
	}
	vs.state.Photos = filtered
	if err := vs.persistAndTriggerSyncLocked(); err != nil {
		return Photo{}, err
	}
	return p, nil
}

func (vs *VaultStore) UpdatePhotoMeta(photoID, title, subtitle, category, description string, requester PublicUser) (Photo, error) {
	vs.mu.Lock()
	defer vs.mu.Unlock()

	for i := range vs.state.Photos {
		if vs.state.Photos[i].ID == photoID {
			if requester.Role != RoleAdmin && vs.state.Photos[i].UploaderID != requester.ID {
				return Photo{}, errors.New("bạn chỉ có thể chỉnh sửa ảnh do chính mình tải lên")
			}
			vs.state.Photos[i].Title = strings.TrimSpace(title)
			vs.state.Photos[i].Subtitle = strings.TrimSpace(subtitle)
			vs.state.Photos[i].Category = strings.TrimSpace(category)
			vs.state.Photos[i].Description = strings.TrimSpace(description)
			if err := vs.persistAndTriggerSyncLocked(); err != nil {
				return Photo{}, err
			}
			return vs.state.Photos[i], nil
		}
	}
	return Photo{}, errors.New("không tìm thấy ảnh")
}

func (vs *VaultStore) DeletePhoto(photoID string, requester PublicUser) (Photo, error) {
	vs.mu.Lock()
	defer vs.mu.Unlock()

	for i, p := range vs.state.Photos {
		if p.ID == photoID {
			if requester.Role != RoleAdmin && p.UploaderID != requester.ID {
				return Photo{}, errors.New("chỉ Quản trị viên hoặc người đăng ảnh mới được phép xóa")
			}
			vs.state.Photos = append(vs.state.Photos[:i], vs.state.Photos[i+1:]...)
			if p.LocalFile != "" {
				_ = os.Remove(filepath.Join(vs.mediaDir, p.LocalFile))
			}
			if err := vs.persistAndTriggerSyncLocked(); err != nil {
				return Photo{}, err
			}
			return p, nil
		}
	}
	return Photo{}, errors.New("không tìm thấy ảnh")
}

// ImportDrivePhotos merges newly discovered images from the connected Google Drive folder
// without duplicating existing DriveFileIDs, and strips built-in demo sample photos once real Drive photos arrive.
func (vs *VaultStore) ImportDrivePhotos(remotePhotos []Photo) int {
	if len(remotePhotos) == 0 {
		return 0
	}
	vs.mu.Lock()
	defer vs.mu.Unlock()

	knownDriveIDs := make(map[string]bool, len(vs.state.Photos))
	for _, p := range vs.state.Photos {
		if p.DriveFileID != "" {
			knownDriveIDs[p.DriveFileID] = true
		}
	}

	added := 0
	for _, rp := range remotePhotos {
		if rp.DriveFileID == "" || knownDriveIDs[rp.DriveFileID] {
			continue
		}
		knownDriveIDs[rp.DriveFileID] = true
		vs.state.Photos = append(vs.state.Photos, rp)
		added++
	}

	// Once real user/Drive photos exist, automatically clear the built-in Unsplash demo showcase items
	hasReal := false
	for _, p := range vs.state.Photos {
		if p.UploaderID != "system" {
			hasReal = true
			break
		}
	}
	if hasReal {
		filtered := make([]Photo, 0, len(vs.state.Photos))
		for _, p := range vs.state.Photos {
			if p.UploaderID != "system" {
				filtered = append(filtered, p)
			}
		}
		if len(filtered) != len(vs.state.Photos) {
			vs.state.Photos = filtered
			added++
		}
	}

	if added > 0 {
		_ = vs.persistAndTriggerSyncLocked()
	}
	return added
}

// --- Google Drive Config ---

func (vs *VaultStore) GetDriveConfig() DriveConfig {
	vs.mu.RLock()
	defer vs.mu.RUnlock()
	return vs.state.Drive
}

func (vs *VaultStore) UpdateDriveConfig(fn func(cfg *DriveConfig)) error {
	vs.mu.Lock()
	defer vs.mu.Unlock()
	fn(&vs.state.Drive)
	return vs.saveLocalLocked()
}

func defaultShowcasePhotos() []Photo {
	base := time.Now().UTC().Add(-24 * time.Hour)
	samples := []struct {
		title, sub, cat, desc, url string
	}{
		{
			"Summer Gaze.", "Bright, without trying.", "ALBUM CHUNG · KHOẢNH KHẮC",
			"Ánh nắng rực rỡ và màu sắc trong trẻo lưu giữ trọn vẹn năng lượng tươi mới của cả nhóm.",
			"https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=900&q=85",
		},
		{
			"Off Duty.", "Keep it effortless.", "KỶ NIỆM · ĐỜI THƯỜNG",
			"Phong thái tự nhiên, nhẹ nhàng và đầy cảm hứng trong những buổi gặp gỡ cuối tuần.",
			"https://images.unsplash.com/photo-1517841905240-472988babdf9?auto=format&fit=crop&w=900&q=85",
		},
		{
			"Pink Attitude.", "A little character.", "CHÂN DUNG · NGHỆ THUẬT",
			" Tông màu ấm áp hòa quyện cùng đường nét chân dung sắc sảo, đậm dấu ấn cá nhân.",
			"https://images.unsplash.com/photo-1524504388940-b1c1722653e1?auto=format&fit=crop&w=900&q=85",
		},
		{
			"Golden Ease.", "A softer kind of glow.", "DÃ NGOẠI · HOÀNG HÔN",
			"Khoảnh khắc nắng chiều dịu êm phủ lên khung hình vẻ đẹp bình yên và sâu lắng.",
			"https://images.unsplash.com/photo-1529626455594-4ff0802cfb7e?auto=format&fit=crop&w=900&q=85",
		},
		{
			"Urban Rhythm.", "Sharp lines in motion.", "SỰ KIỆN · NỘI BỘ",
			"Nhịp sống hiện đại được bắt trọn qua góc máy tinh tế và chiều sâu không gian.",
			"https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=900&q=85",
		},
		{
			"Quiet Horizon.", "Calm mind, clear frame.", "DU LỊCH · KHÁM PHÁ",
			"Góc nhìn thoáng đãng mở ra không gian thư thái sau những ngày làm việc hết mình.",
			"https://images.unsplash.com/photo-1488426862026-3ee34a7d66df?auto=format&fit=crop&w=900&q=85",
		},
		{
			"Morning Light.", "Pure and candid.", "KỶ NIỆM · ĐỜI THƯỜNG",
			"Nụ cười rạng rỡ dưới ánh sáng ban mai tự nhiên, chân thật trong từng khoảnh khắc.",
			"https://images.unsplash.com/photo-1539571696357-5a69c17a67c6?auto=format&fit=crop&w=900&q=85",
		},
		{
			"Velvet Dusk.", "Evening stories.", "SỰ KIỆN · NỘI BỘ",
			"Sắc màu chiều tối sang trọng, lưu giữ những câu chuyện đáng nhớ của tập thể.",
			"https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?auto=format&fit=crop&w=900&q=85",
		},
		{
			"Breeze & Sun.", " Carefree chapters.", "DU LỊCH · KHÁM PHÁ",
			"Những chuyến đi gắn kết mọi người với khung cảnh thiên nhiên tươi đẹp.",
			"https://images.unsplash.com/photo-1494790108377-be9c29b29330?auto=format&fit=crop&w=900&q=85",
		},
	}

	out := make([]Photo, 0, len(samples))
	for i, s := range samples {
		out = append(out, Photo{
			ID:           fmt.Sprintf("sample_%02d", i+1),
			Title:        s.title,
			Subtitle:     s.sub,
			Category:     s.cat,
			Description:  strings.TrimSpace(s.desc),
			FileName:     fmt.Sprintf("showcase_%02d.jpg", i+1),
			MimeType:     "image/jpeg",
			ExternalURL:  s.url,
			UploaderID:   "system",
			UploaderName: "Bộ sưu tập mẫu",
			CreatedAt:    base.Add(time.Duration(-i) * time.Hour),
		})
	}
	return out
}
