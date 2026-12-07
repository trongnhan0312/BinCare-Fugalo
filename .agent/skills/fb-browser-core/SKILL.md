---
name: fb-browser-core
description: Kiến trúc lõi trình duyệt chống truy vết (BaseBrowserEngine -> CamoufoxEngine), cố định vân tay theo UID và lớp tương tác SafeFBPage chống gãy DOM cho dự án BinCare.
---

# Facebook Browser Core (`fb-browser-core`)

Skill này quy định tiêu chuẩn bắt buộc cho toàn bộ tầng khởi tạo trình duyệt, quản lý profile và mọi thao tác DOM trên Facebook trong `python/browser_engine/` và `src/main/automation/`.

## 1. Kiến trúc Adapter (`BaseBrowserEngine` -> `CamoufoxEngine`)
- Mọi nghiệp vụ (login, nuôi tài khoản, kiểm tra sức khỏe, seeding) chỉ giao tiếp với `BaseBrowserEngine` (`python/browser_engine/base.py`), không gọi trực tiếp API khởi tạo trình duyệt rải rác.
- Triển khai chuẩn hiện tại là `CamoufoxEngine` (`python/browser_engine/camoufox_engine.py`), thiết kế sẵn sàng mở rộng `PatchrightEngine` hoặc Local API mà không phải sửa nghiệp vụ.

## 2. Cô lập Profile & Cố định Vân tay theo UID (Bắt buộc)
Mỗi tài khoản phải được lưu trong thư mục độc lập:
```text
profiles/
└── {uid}/
    ├── browser_data/        # user_data_dir (Cookie, LocalStorage, Cache, IndexedDB)
    └── fingerprint.json     # Lưu cứng biến môi trường CAMOU_* và firefox_user_prefs
```
- **Lần mở đầu tiên:** Gọi `camoufox.utils.launch_options(...)` để sinh cấu hình chuẩn, trích xuất toàn bộ key bắt đầu bằng `CAMOU_` và `firefox_user_prefs` lưu xuống `fingerprint.json`.
- **Các lần mở sau:** Đọc lại `fingerprint.json`, nạp nguyên bộ `CAMOU_*` và `firefox_user_prefs`, chỉ cập nhật `executable_path` mới nhất từ hệ thống. **Tuyệt đối cấm** sinh lại vân tay phần cứng mới cho UID đã có `fingerprint.json`.
- Khởi chạy bằng `AsyncCamoufox(from_options=opts, persistent_context=True, user_data_dir=...)`.

## 3. Tự động khớp OS, Đồng bộ Proxy/GeoIP & Humanize
- **Khớp hệ điều hành thật:** Tự động nhận diện OS máy chủ qua `platform.system()` (`windows` / `macos` / `linux`) truyền vào tham số `os` của Camoufox (tránh sai lệch OS gây kích hoạt canvas noise).
- **Proxy & GeoIP:** Hỗ trợ đầy đủ HTTP và SOCKS5 (có/không `username`/`password`). Khi có proxy, **bắt buộc** bật `geoip=True` để đồng bộ Timezone, Locale, Geolocation và WebRTC theo IP thực của proxy. **Cấm hardcode** `Asia/Ho_Chi_Minh`.
- **Hành vi nhất quán (`humanize`):** Bật `humanize` với `seed` cố định tính từ `uid` (`deterministic_seed(uid)`) để nhịp di chuột/cuộn trang/gõ phím ổn định giữa các phiên.
- **Quản lý tài nguyên:** Giới hạn số trình duyệt chạy đồng thời bằng `asyncio.Semaphore`, dọn dẹp context/browser trong `try / finally` và hỗ trợ `stop_event` (`asyncio.Event`).

## 4. Lớp tương tác toàn diện `SafeFBPage` (`python/browser_engine/safe_page.py`)
Mọi kịch bản tương tác phải gọi qua `SafeFBPage`, không gọi thẳng `page.locator(...).click()` rời rạc:
- **Semantic Multi-Strategy Locator (`LocatorSpec`):**
  - **CẤM** class CSS obfuscated của Facebook (`.x1i10hfl`, `.xjbqb8w`, ...) và **CẤM** XPath tuyệt đối (`/html/body/div[1]/...`).
  - Ưu tiên theo thứ tự: `data-testid` -> `role` + `name` (regex song ngữ Việt–Anh) -> `label` -> `placeholder` -> `text` -> thuộc tính ổn định (`name="email"`, `contenteditable="true"`, `aria-label`).
  - Dùng `scope` (`[role="article"]`, `[role="dialog"]`) để cô lập vùng tìm kiếm.
- **Thao tác giống người thật:**
  - `safe_click`: cuộn vào khung nhìn, kiểm tra hiển thị thực (`bounding_box`), chờ ngắn tự nhiên rồi click.
  - `safe_hover`: di chuột ổn định (dùng cho thanh thả cảm xúc).
  - `safe_type`: hỗ trợ cả `<input>`/`<textarea>` và `div[role="textbox"][contenteditable="true"]`, bảo toàn dấu tiếng Việt & Emoji (`insert_text`), hỗ trợ Spintax đa tầng (`{A|B|{C|D}}`).
  - `human_scroll`: cuộn từng nhịp với khoảng dừng đọc tự nhiên.
- **Chống lỗi đóng trang đột ngột:**
  - Gọi `ensure_alive()` kiểm tra `stop_event` và `page.is_closed()` trước mọi lệnh Playwright.
  - Bắt `playwright.async_api.Error` chứa lỗi đóng target/context/browser và ném `BrowserClosedError` sạch, không spam traceback.
  - Mọi vòng lặp chờ bắt buộc có deadline bằng `time.monotonic()`.
- **Global Guard & Debug Snapshot:**
  - `global_guard()` tự đóng popup cản click (`dismiss_popups()`) và phát hiện nhanh: `LIVE`, `LOGGED_OUT`, `PRE_AUTH_CAPTCHA` (dừng ngay `NEED_CAPTCHA`, không treo chờ vô hạn), `TWO_FACTOR_APP_APPROVAL`, `TWO_FACTOR_CODE_INPUT`, `TRUST_DEVICE`, `CHECKPOINT_956`, `CHECKPOINT_282`, `ACTION_BLOCKED`.
  - Khi gặp lỗi không xác định (`UNKNOWN`) hoặc thiếu phần tử quan trọng, gọi `save_debug_snapshot()` lưu `screenshot.png` + `snapshot.json` vào `logs/debug/{uid}/{timestamp}/`.

## 5. Chuẩn Logging
Mọi log từ tầng Python phải dùng định dạng chuẩn:
`[UID] [MODULE] Message` (ví dụ: `[100094272315544] [CAMOUFOX] Đã tái sử dụng fingerprint.json`).
