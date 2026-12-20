# =============================================================================
# SCRIPT TRIỂN KHAI 1 LỆNH LÊN GOOGLE CLOUD RUN (POWERSHELL)
# =============================================================================
param(
    [Parameter(Mandatory=$true)]
    [string]$ProjectId,

    [string]$ServiceName = "kho-anh-noi-bo",
    [string]$Region = "asia-southeast1",
    [string]$AdminEmail = "admin@noibo.local",
    [Parameter(Mandatory=$true)]
    [string]$AdminPassword,

    [string]$GoogleClientId = "",
    [string]$GoogleClientSecret = "",
    [string]$GoogleRefreshToken = "",
    [string]$GoogleDriveFolderId = ""
)

$ErrorActionPreference = "Stop"

$GcloudCmd = "gcloud"
if (-not (Get-Command $GcloudCmd -ErrorAction SilentlyContinue)) {
    $LocalGcloud = "$env:LOCALAPPDATA\google-cloud-sdk\bin\gcloud.cmd"
    if (Test-Path $LocalGcloud) {
        $GcloudCmd = $LocalGcloud
    }
}

Write-Host "🚀 Đang kích hoạt dịch vụ Cloud Run, Cloud Build & Google Drive API trên Project: $ProjectId ..." -ForegroundColor Cyan
& $GcloudCmd config set project $ProjectId
& $GcloudCmd services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com drive.googleapis.com

$JwtSecret = -join ((48..57) + (97..102) | Get-Random -Count 48 | ForEach-Object {[char]$_})

$EnvVars = "ADMIN_EMAIL=$AdminEmail,ADMIN_PASSWORD=$AdminPassword,JWT_SECRET=$JwtSecret"
if ($GoogleClientId -ne "")     { $EnvVars += ",GOOGLE_CLIENT_ID=$GoogleClientId" }
if ($GoogleClientSecret -ne "") { $EnvVars += ",GOOGLE_CLIENT_SECRET=$GoogleClientSecret" }
if ($GoogleRefreshToken -ne "") { $EnvVars += ",GOOGLE_REFRESH_TOKEN=$GoogleRefreshToken" }
if ($GoogleDriveFolderId -ne ""){ $EnvVars += ",GOOGLE_DRIVE_FOLDER_ID=$GoogleDriveFolderId" }

Write-Host "☁️ Đang đóng gói Container và triển khai lên Google Cloud Run ($Region)..." -ForegroundColor Cyan
& $GcloudCmd run deploy $ServiceName `
    --source . `
    --region $Region `
    --allow-unauthenticated `
    --memory 512Mi `
    --cpu 1 `
    --max-instances 3 `
    --set-env-vars "$EnvVars"

Write-Host "✅ Triển khai hoàn tất! Bạn hãy mở đường dẫn Service URL ở trên, đăng nhập Admin để duyệt thành viên & đồng bộ Google Drive." -ForegroundColor Green
