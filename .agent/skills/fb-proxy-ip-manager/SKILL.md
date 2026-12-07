---
name: fb-proxy-ip-manager
description: Quản lý Proxy tĩnh (HTTP/SOCKS5), Proxy xoay theo API (TMProxy, Tinsoft, XProxy, WWProxy, custom webhook), Pre-flight Health Check chống rò rỉ IP thật và hàng đợi xoay IP theo key.
---

# Proxy & IP Manager (`fb-proxy-ip-manager`)

Skill này quy định kiến trúc quản lý Proxy và kiểm tra kết nối trước khi mở trình duyệt trong `python/proxy_manager/` và `src/main/automation/proxy.ts`.

## 1. Kiến trúc `BaseProxyProvider`
Chuẩn hóa mọi nguồn proxy qua một interface chung `BaseProxyProvider`:
- **`StaticProxyProvider`:** Hỗ trợ HTTP và SOCKS5 (có hoặc không `username`/`password`), gắn cố định 1:1 theo UID để hạn chế đổi IP đột ngột.
- **`RotatingProxyProvider`:** Adapter chuẩn cho các dịch vụ proxy xoay phổ biến tại Việt Nam và webhook tùy chỉnh:
  - `TMProxy`
  - `Tinsoft`
  - `XProxy`
  - `WWProxy`
  - `CustomWebhookProxy` (URL đổi IP + JSON path ánh xạ `host:port` hoặc `proxy`)

## 2. Pre-flight Health Check (Bắt buộc trước khi mở trình duyệt)
Trước khi gọi `CamoufoxEngine.open_context(...)`, nếu tài khoản có cấu hình proxy (hoặc app bật chế độ `requireProxy`):
1. Gửi request kiểm tra qua `httpx.AsyncClient` đi qua chính proxy đó (timeout cấu hình, mặc định 10–15s).
2. Thu thập:
   - `ok`: proxy sống/chết
   - `latency_ms`: độ trễ thực tế
   - `exit_ip`: địa chỉ IP đầu ra thực tế
   - `country_code` & `timezone`: quốc gia và múi giờ của IP đầu ra
3. **Fail-Closed (Chống rò rỉ IP thật):** Nếu proxy chết, sai xác thực (`407`), hoặc timeout -> **chặn mở trình duyệt ngay lập tức**, trả về lỗi rõ ràng lên UI/log `[UID] [PROXY] ...`. Tuyệt đối không fallback sang mạng thật của máy chủ.

## 3. Hàng đợi xoay IP theo Key (Rotation Queue & Cooldown)
- Khi nhiều tài khoản dùng chung 1 API key xoay IP:
  - Quản lý một `asyncio.Lock` riêng theo từng `api_key`.
  - Chạy tuần tự theo batch trên cùng key; chỉ gọi API đổi IP mới khi đã qua thời gian `cooldown_sec` (ví dụ 60–120s theo quy định nhà cung cấp).
  - Nếu API trả về còn thời gian chờ đổi IP, đợi đúng phần dư bằng `asyncio.sleep` có kiểm tra `stop_event`.
- Khi đổi Proxy mới cho một UID đã có `fingerprint.json`, chỉ cập nhật cấu hình mạng/GeoIP — **giữ nguyên vân tay phần cứng gốc** trong `fingerprint.json`.
