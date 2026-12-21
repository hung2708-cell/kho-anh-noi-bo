package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"testing"

	"internal-photo-vault/internal/gdrive"
	"internal-photo-vault/internal/server"
	"internal-photo-vault/internal/store"
)

func TestEndToEndAuthApprovalAndPhotoUpload(t *testing.T) {
	tmpDir, err := os.MkdirTemp("", "vault-e2e-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tmpDir)

	vs, err := store.NewVaultStore(tmpDir)
	if err != nil {
		t.Fatal(err)
	}
	dm := gdrive.NewSyncManager(vs)
	app := server.NewAppServer(vs, dm, os.DirFS("./web"))

	ts := httptest.NewServer(app.Routes())
	defer ts.Close()

	// 1. Register a pending internal member
	regBody, _ := json.Marshal(map[string]string{
		"email":        "member1@noibo.local",
		"display_name": "Thanh Vien 01",
		"password":     "MatKhau123",
	})
	resp, err := http.Post(ts.URL+"/api/auth/register", "application/json", bytes.NewReader(regBody))
	if err != nil || resp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 register, got %v (err=%v)", resp.StatusCode, err)
	}
	resp.Body.Close()

	// 2. Pending member CANNOT login before Admin approval
	loginMemberBody, _ := json.Marshal(map[string]string{
		"email":    "member1@noibo.local",
		"password": "MatKhau123",
	})
	resp, err = http.Post(ts.URL+"/api/auth/login", "application/json", bytes.NewReader(loginMemberBody))
	if err != nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected pending user login to be blocked (401), got %d", resp.StatusCode)
	}
	resp.Body.Close()

	// 3. Admin logs in & approves member
	adminJar, _ := cookiejar.New(nil)
	adminClient := &http.Client{Jar: adminJar}
	adminLoginBody, _ := json.Marshal(map[string]string{
		"email":    "admin@noibo.local",
		"password": "Admin@123456",
	})
	resp, err = adminClient.Post(ts.URL+"/api/auth/login", "application/json", bytes.NewReader(adminLoginBody))
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("admin login failed: %v", err)
	}
	resp.Body.Close()

	resp, err = adminClient.Get(ts.URL + "/api/admin/users")
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("admin list users failed")
	}
	var usersRes struct {
		Users []store.PublicUser `json:"users"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&usersRes)
	resp.Body.Close()

	var pendingID string
	for _, u := range usersRes.Users {
		if u.Email == "member1@noibo.local" && u.Status == store.StatusPending {
			pendingID = u.ID
		}
	}
	if pendingID == "" {
		t.Fatalf("pending user not found in admin list")
	}

	approvePatch, _ := json.Marshal(map[string]string{"status": "approved"})
	patchReq, _ := http.NewRequest("PATCH", ts.URL+"/api/admin/users/"+pendingID, bytes.NewReader(approvePatch))
	patchReq.Header.Set("Content-Type", "application/json")
	resp, err = adminClient.Do(patchReq)
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("approve user failed: %d", resp.StatusCode)
	}
	resp.Body.Close()

	// 4. Approved member logs in & uploads a PNG photo to the shared vault
	memJar, _ := cookiejar.New(nil)
	memClient := &http.Client{Jar: memJar}
	resp, err = memClient.Post(ts.URL+"/api/auth/login", "application/json", bytes.NewReader(loginMemberBody))
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("approved member should login cleanly, got %d", resp.StatusCode)
	}
	resp.Body.Close()

	// 1x1 valid PNG
	pngBytes, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=")
	var mpBuf bytes.Buffer
	mw := multipart.NewWriter(&mpBuf)
	fw, _ := mw.CreateFormFile("photos", "kyniem.png")
	_, _ = fw.Write(pngBytes)
	_ = mw.WriteField("title", "Chuyến đi Đà Lạt.")
	_ = mw.WriteField("subtitle", "Sương sớm bình yên.")
	_ = mw.WriteField("category", "DU LỊCH NỘI BỘ")
	_ = mw.Close()

	resp, err = memClient.Post(ts.URL+"/api/photos/upload", mw.FormDataContentType(), &mpBuf)
	if err != nil || resp.StatusCode != http.StatusCreated {
		bodyTxt, _ := io.ReadAll(resp.Body)
		t.Fatalf("photo upload failed (%d): %s", resp.StatusCode, string(bodyTxt))
	}
	var upRes struct {
		Uploaded []struct {
			ID       string `json:"id"`
			ImageURL string `json:"image_url"`
		} `json:"uploaded"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&upRes)
	resp.Body.Close()

	if len(upRes.Uploaded) != 1 {
		t.Fatalf("expected 1 uploaded photo, got %d", len(upRes.Uploaded))
	}

	// 5. Verify image streaming endpoint serves exact bytes
	mediaResp, err := memClient.Get(ts.URL + upRes.Uploaded[0].ImageURL)
	if err != nil || mediaResp.StatusCode != http.StatusOK {
		t.Fatalf("media stream failed: %d", mediaResp.StatusCode)
	}
	servedBytes, _ := io.ReadAll(mediaResp.Body)
	mediaResp.Body.Close()
	if !bytes.Equal(servedBytes, pngBytes) {
		t.Fatalf("served image bytes mismatch")
	}
}

func TestColdStartStatelessAdminTokenSurvivesContainerWipe(t *testing.T) {
	t.Setenv("ADMIN_EMAIL", "hungla.gtvt@gmail.com")
	t.Setenv("ADMIN_PASSWORD", "MatKhauAdminTest@2026")
	t.Setenv("GOOGLE_REFRESH_TOKEN", "1//test-refresh-token-seed")

	// Instance 1: Fresh container cold start (no JWT_SECRET set manually)
	dir1, err := os.MkdirTemp("", "vault-cold1-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir1)

	vs1, err := store.NewVaultStore(dir1)
	if err != nil {
		t.Fatal(err)
	}
	adminUser, err := vs1.Authenticate("hungla.gtvt@gmail.com", "MatKhauAdminTest@2026")
	if err != nil {
		t.Fatalf("authenticate on instance 1 failed: %v", err)
	}
	tok, err := vs1.SignToken(adminUser, 3600*1e9)
	if err != nil {
		t.Fatalf("sign token failed: %v", err)
	}

	// Instance 2: Render spins down container & wipes /tmp completely, creating brand new VaultStore
	dir2, err := os.MkdirTemp("", "vault-cold2-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir2)

	vs2, err := store.NewVaultStore(dir2)
	if err != nil {
		t.Fatal(err)
	}
	verifiedUser, err := vs2.VerifyToken(tok)
	if err != nil {
		t.Fatalf("expected JWT session to survive container wipe without logging user out, got error: %v", err)
	}
	if verifiedUser.Email != "hungla.gtvt@gmail.com" || verifiedUser.Role != store.RoleAdmin {
		t.Fatalf("unexpected verified user after cold start: %+v", verifiedUser)
	}
}

func TestLoginSetsSessionCookieAndLogoutClearsIt(t *testing.T) {
	tmpDir, err := os.MkdirTemp("", "vault-cookie-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tmpDir)

	vs, err := store.NewVaultStore(tmpDir)
	if err != nil {
		t.Fatal(err)
	}
	dm := gdrive.NewSyncManager(vs)
	app := server.NewAppServer(vs, dm, os.DirFS("./web"))

	ts := httptest.NewServer(app.Routes())
	defer ts.Close()

	loginBody, _ := json.Marshal(map[string]string{
		"email":    "admin@noibo.local",
		"password": "Admin@123456",
	})
	resp, err := http.Post(ts.URL+"/api/auth/login", "application/json", bytes.NewReader(loginBody))
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("login failed: %v", err)
	}
	defer resp.Body.Close()

	var loginCookie *http.Cookie
	for _, c := range resp.Cookies() {
		if c.Name == "vault_session" {
			loginCookie = c
			break
		}
	}
	if loginCookie == nil {
		t.Fatalf("expected vault_session cookie on login")
	}
	if loginCookie.MaxAge != 0 || !loginCookie.Expires.IsZero() {
		t.Fatalf("expected session cookie (MaxAge=0, zero Expires), got MaxAge=%d Expires=%v", loginCookie.MaxAge, loginCookie.Expires)
	}

	logoutResp, err := http.Post(ts.URL+"/api/auth/logout", "application/json", nil)
	if err != nil || logoutResp.StatusCode != http.StatusOK {
		t.Fatalf("logout failed: %v", err)
	}
	defer logoutResp.Body.Close()

	var logoutCookie *http.Cookie
	for _, c := range logoutResp.Cookies() {
		if c.Name == "vault_session" {
			logoutCookie = c
			break
		}
	}
	if logoutCookie == nil {
		t.Fatalf("expected vault_session clearing cookie on logout")
	}
	if logoutCookie.MaxAge >= 0 {
		t.Fatalf("expected MaxAge < 0 on logout cookie, got %d", logoutCookie.MaxAge)
	}
}
