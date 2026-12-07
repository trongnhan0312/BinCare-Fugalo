---
name: fb-checkpoint-recovery
description: Kiểm tra sức khỏe tài khoản đa tầng, Auto-Backup khi LIVE, đọc Mail OTP (OAuth2 Microsoft Graph / IMAP / Webmail API) và State-Machine hỗ trợ xử lý Checkpoint 956/282 an toàn.
---

# Checkpoint Recovery & Auto-Backup (`fb-checkpoint-recovery`)

Skill này quy định quy trình kiểm tra sức khỏe tài khoản, sao lưu tự động và hỗ trợ khôi phục tài khoản khi gặp checkpoint trong `python/recovery/` và `src/main/automation/`.

## 1. Phân loại trạng thái sức khỏe đa tầng
Mọi bộ kiểm tra phải phân tách chính xác các trạng thái chuẩn:
- `LIVE`: Đã có phiên hợp lệ (`c_user` + `xs` + giao diện chính).
- `DIE_COOKIE` / `LOGGED_OUT`: Cookie hết hạn, cần `context.clear_cookies()` trước khi đăng nhập lại.
- `NEED_CAPTCHA` / `PRE_AUTH_CAPTCHA`: Trang yêu cầu xác minh bảo mật trước đăng nhập.
- `TWO_FACTOR_APP_APPROVAL` / `TWO_FACTOR_CODE_INPUT`: Yêu cầu xác thực 2FA.
- `CHECKPOINT_956`: Khóa bảo mật (tìm hiểu thêm / xác minh email).
- `CHECKPOINT_282`: Tạm ngưng 180 ngày / yêu cầu xác minh danh tính.
- `DISABLED`: Tài khoản đã bị vô hiệu hóa vĩnh viễn.
- `ACTION_BLOCKED`: Tạm khóa tính năng tương tác.

## 2. Auto-Backup định kỳ khi tài khoản `LIVE`
Mỗi khi phiên đạt trạng thái `LIVE`, tự động trích xuất và lưu lại vào DB/Store (đã mã hóa `safeStorage` cho dữ liệu nhạy cảm):
- Bộ cookie mới nhất thuộc domain `.facebook.com`
- Thời điểm `lastLiveAt`
- Thông tin cơ bản (tên hiển thị, email liên kết, ngày sinh, số lượng/danh sách bạn bè mẫu nếu truy cập được)

## 3. Mail OTP Client đa nguồn (`BaseMailOtpClient`)
- **Hotmail / Outlook (OAuth2 ưu tiên):** Sử dụng Microsoft Graph API / OAuth2 với `refresh_token` + `client_id` (vì Microsoft đã tắt đăng nhập IMAP bằng mật khẩu thường), có fallback IMAP SSL nếu máy chủ mail hỗ trợ.
- **Webmail API Adapter:** Hỗ trợ gọi HTTP (`httpx.AsyncClient`) đọc hộp thư các domain mail clone phổ biến (như `fviainboxes.com` hoặc endpoint webmail tùy chỉnh).
- **Trích xuất OTP chính xác:** Lọc email từ Facebook trong vòng `N` phút gần nhất, dùng regex chuyên biệt để lấy đúng mã 6–8 chữ số (tránh nhầm với năm, mã đơn hàng hoặc ID HTML).

## 4. Xử lý xác minh CAPTCHA (Quy tắc an toàn bắt buộc)
- **Không tự động vượt hoặc giải CAPTCHA/anti-bot bằng mã nguồn.**
- Khi gặp `PRE_AUTH_CAPTCHA` hoặc màn hình CAPTCHA trong quá trình gỡ checkpoint:
  - Ở chế độ `headless=True`: dừng ngay và trả về trạng thái `NEED_CAPTCHA`.
  - Ở chế độ hiển thị (`headless=False`) và bật `MANUAL_WAIT`: thông báo rõ trên UI/log và chờ tối đa `manual_captcha_timeout_sec` (có deadline `time.monotonic()`) để **người dùng tự hoàn thành xác minh trực tiếp trong cửa sổ trình duyệt**.

## 5. Luồng State-Machine hỗ trợ Checkpoint
- **Checkpoint 956:** Phát hiện nút Bắt đầu/Tìm hiểu thêm -> chọn nhận mã qua Email -> gọi `BaseMailOtpClient` lấy mã OTP mới nhất -> nhập OTP qua `SafeFBPage.safe_type` -> nếu yêu cầu đổi mật khẩu mới thì sinh mật khẩu mạnh, cập nhật và lưu lại mật khẩu + cookie mới vào DB.
- **Checkpoint 282:** Phát hiện trạng thái `CHECKPOINT_282`, nếu gặp bước xác minh CAPTCHA thì chuyển sang `MANUAL_WAIT` để người dùng xác nhận trực tiếp; hỗ trợ chọn tệp ảnh chân dung từ thư mục người dùng chỉ định khi màn hình yêu cầu tải ảnh xác minh.
