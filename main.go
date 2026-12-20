package main

import (
	"context"
	"embed"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"internal-photo-vault/internal/gdrive"
	"internal-photo-vault/internal/server"
	"internal-photo-vault/internal/store"
)

//go:embed web/*
var embeddedWeb embed.FS

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	dataDir := os.Getenv("DATA_DIR")
	if dataDir == "" {
		dataDir = "./data"
	}

	vaultStore, err := store.NewVaultStore(dataDir)
	if err != nil {
		log.Fatalf("[FATAL] Khởi tạo kho dữ liệu thất bại: %v", err)
	}

	driveManager := gdrive.NewSyncManager(vaultStore)
	if driveManager.IsConfigured() {
		log.Printf("[DRIVE] Đang khôi phục trạng thái tài khoản & kho ảnh từ Google Drive...")
		if err := driveManager.BootstrapFromDrive(); err != nil {
			log.Printf("[DRIVE-WARN] Khôi phục lần đầu từ Google Drive chưa hoàn tất: %v", err)
		} else {
			log.Printf("[DRIVE] Đã đồng bộ dữ liệu từ Google Drive thành công!")
		}
	} else {
		log.Printf("[DRIVE-WARN] Chưa cấu hình GOOGLE_REFRESH_TOKEN trong biến môi trường — dữ liệu hiện đang lưu tạm trên container (%s)!", dataDir)
	}

	// Self keep-alive loop for Render Web Service (prevents 15-minute idle spin-down while running)
	go startSelfKeepAlive(port)

	webSubFS, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		log.Fatalf("[FATAL] Lỗi nhúng giao diện tĩnh: %v", err)
	}

	app := server.NewAppServer(vaultStore, driveManager, webSubFS)

	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           app.Routes(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       120 * time.Second,
		WriteTimeout:      120 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	go func() {
		log.Printf("================================================================")
		log.Printf(" ✨ KHO ẢNH NỘI BỘ 3D ĐÃ KHỞI ĐỘNG TẠI: http://localhost:%s", port)
		log.Printf(" 🔐 Tài khoản Admin mặc định: admin@noibo.local / Admin@123456")
		log.Printf(" ☁️  Sẵn sàng chạy Local hoặc triển khai Google Cloud Run!")
		log.Printf("================================================================")
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("[FATAL] HTTP server dừng đột ngột: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	<-stop

	log.Printf("[INFO] Đang đóng kết nối an toàn...")
	// Flush latest vault state to Google Drive synchronously before container exits (SIGTERM on Render spin-down / redeploy)
	if driveManager.IsConfigured() {
		if snap, err := vaultStore.ExportStateBytes(); err == nil {
			_ = driveManager.PushStateToDrive(snap)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
}

func startSelfKeepAlive(port string) {
	extURL := os.Getenv("RENDER_EXTERNAL_URL")
	if extURL == "" {
		return
	}
	client := &http.Client{Timeout: 15 * time.Second}
	ticker := time.NewTicker(9 * time.Minute)
	defer ticker.Stop()
	for range ticker.C {
		resp, err := client.Get(extURL + "/healthz")
		if err == nil {
			_ = resp.Body.Close()
		}
	}
}
