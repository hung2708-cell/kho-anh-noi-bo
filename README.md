# 💜 Kho Ảnh Nội Bộ 3D — Google Cloud Run & Google Drive Sync

Ứng dụng Web lưu trữ & triển lãm ảnh nội bộ với hiệu ứng **Đăng nhập Chú Cú Tương Tác (Ngày/Đêm)** và **Vòng Cung 3D Curved Carousel 60fps + Lightbox Filmstrip**, hỗ trợ tải ảnh trực tiếp trên cả máy tính lẫn điện thoại và lưu trữ đồng bộ về **Google Drive**.

---

## 1. Chạy thử ngay trên máy tính của anh (1 Click)

Tại thư mục `d:\web image`, mở PowerShell và chạy:

```powershell
.\photo-vault.exe
```

- Mở trình duyệt tại: **http://localhost:8080**
- **Tài khoản Admin mặc định**:
  - Email: `admin@noibo.local`
  - Mật khẩu: `Admin@123456`
  *(Anh có thể đổi ngay trong bảng **Quản trị** hoặc đặt qua biến môi trường `ADMIN_EMAIL`, `ADMIN_PASSWORD`)*

---

## 2. Kết nối Kho lưu trữ Google Drive cá nhân (OAuth2 1 lần duy nhất)

Để toàn bộ ảnh tải lên và danh sách tài khoản thành viên được lưu vĩnh viễn trên Google Drive của anh (đặc biệt quan trọng khi chạy trên **Google Cloud Run**):

1. Truy cập [Google Cloud Console](https://console.cloud.google.com/):
   - Vào **APIs & Services → Library** → tìm **Google Drive API** và bấm **Enable**.
   - Vào **APIs & Services → OAuth consent screen** → cấu hình External/Internal và thêm Gmail của anh vào *Test users* (hoặc Publish app).
   - Vào **APIs & Services → Credentials → Create Credentials → OAuth client ID** → chọn **Web application**.
   - Ở mục **Authorized redirect URIs**, dán đường dẫn hiển thị trong tab **Quản trị → Kết nối Google Drive** của web:
     - Khi test ở máy: `http://localhost:8080/api/admin/drive/callback`
     - Khi lên Cloud Run: `https://<ten-dich-vu-cua-anh>.run.app/api/admin/drive/callback`
2. Mở web → Đăng nhập Admin → Bấm **Quản trị → Kết nối Google Drive**:
   - Dán **Client ID** và **Client Secret** → Bấm **Đăng nhập & Cấp quyền Google Drive**.
   - Hệ thống tự động tạo thư mục `Kho_Anh_Noi_Bo_Vault` trên Google Drive của anh và lưu giữ cả ảnh gốc lẫn file cơ sở dữ liệu tài khoản (`_vault_state_db.json`).

---

## 3. Triển khai lên Google Cloud Run (1 Lệnh duy nhất)

Sau khi cài đặt [Google Cloud SDK (`gcloud`)](https://cloud.google.com/sdk/docs/install) và đăng nhập `gcloud auth login`:

```powershell
.\deploy-cloudrun.ps1 -ProjectId "ten-google-cloud-project-cua-anh" -AdminEmail "email-cua-anh@gmail.com" -AdminPassword "MatKhauAdminManh@2026"
```

> **Mẹo giữ kết nối Google Drive vĩnh viễn qua mọi lần cập nhật Cloud Run**:
> Sau khi bấm kết nối Google Drive lần đầu trên web, hoặc lấy `refresh_token` trong file `data/vault-state.json`, anh có thể truyền thêm `-GoogleClientId`, `-GoogleClientSecret`, `-GoogleRefreshToken` vào lệnh `deploy-cloudrun.ps1`. Khi đó, mỗi khi Cloud Run thức dậy sau thời gian nghỉ, server sẽ tự động đọc lại toàn bộ danh sách thành viên đã duyệt & kho ảnh từ Google Drive của anh trong tích tắc!
