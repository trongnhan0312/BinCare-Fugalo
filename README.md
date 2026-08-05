# BinCare 🪺

Ứng dụng desktop quản lý & **nuôi hàng loạt tài khoản Facebook** — tương tự các phần mềm như Maxcare.

Xây dựng bằng **Electron + React + TypeScript**, dùng **Playwright** để điều khiển trình duyệt Chrome thật (không cần tải thêm browser).

---

## ⚠️ Đọc trước khi dùng

- Việc vận hành nhiều tài khoản và tự động hóa thao tác **vi phạm Điều khoản dịch vụ Facebook**.
- Tài khoản có thể bị **checkpoint, hạn chế tính năng hoặc khóa vĩnh viễn** bất cứ lúc nào — hãy dùng có trách nhiệm và chấp nhận rủi ro.
- Công cụ này **không** né tránh hệ thống phát hiện của Facebook và **không** tự động đăng ký tạo tài khoản mới.
- Dữ liệu (acc, proxy, nhật ký) chỉ được lưu **cục bộ** trên máy bạn (trong thư mục `userData` của app).

---

## 🚀 Cài đặt & chạy

### Yêu cầu
- **Node.js 18+** — tải tại https://nodejs.org (bản LTS)
- **Google Chrome** đã cài (app dùng Chrome hệ thống để điều khiển)

### Cách 1 — Nhấp đúp (đơn giản nhất)
Nhấp đúp file **`run.bat`** — tự cài thư viện lần đầu và mở app.

### Cách 2 — Bằng lệnh
```bash
npm install
npm run dev        # chạy ở chế độ phát triển
# hoặc
npm run build && npm start   # chạy bản đã build
```

### Kiểm tra lỗi TypeScript (tùy chọn)
```bash
npm run typecheck
```

---

## 📖 Hướng dẫn sử dụng nhanh

1. **Thêm tài khoản** (trang *Tài khoản*)
   - Dán cookie đầy đủ: `c_user=1000123; xs=abc; fr=xyz; datr=...`
   - Hoặc định dạng rút gọn: `100012345678901|AbC123...` (uid|xs)
   - Hoặc JSON: `{"name":"Acc A","c_user":"1000123"}`
   - Mỗi dòng = một tài khoản → thêm được hàng loạt. Có thể nhập từ file `.txt/.json`.

2. **Kiểm tra Live** — chọn acc rồi bấm *Kiểm tra* để xác định trạng thái:
   `Hoạt động` / `Checkpoint` / `Bị khóa` / `Cookie chết` / `Không xác định`.

3. **Thêm proxy** (trang *Proxy*) — mỗi acc gắn một proxy riêng để phân tán IP.
   Định dạng: `host:port`, `host:port:user:pass`, `socks5://host:port:user:pass`.

4. **Tạo kế hoạch nuôi** (trang *Tự động hóa*)
   - Chọn hành động: Xem bảng tin · Like · Bình luận · Kết bạn · Đăng trạng thái · Ghé thăm hồ sơ.
   - Chọn acc, số thao tác mỗi lượt, khoảng nghỉ giữa các lượt (ngẫu nhiên để trông tự nhiên).
   - Bấm **Chạy** — app sẽ tự nuôi lần lượt từng acc theo vòng lặp và ghi nhật ký.

5. **Cài đặt** (trang *Cài đặt*)
   - Số acc chạy song song (khuyên 1–4), delay ngẫu nhiên, chạy ẩn (headless), dùng Chrome hệ thống, danh sách bình luận mẫu.

---

## 🗂 Cấu trúc dự án

```
├─ src/
│  ├─ main/               # Process chính (Electron)
│  │  ├─ index.ts         # Khởi tạo cửa sổ, vòng đời app
│  │  ├─ ipc.ts           # Cầu nối IPC giữa giao diện và logic
│  │  ├─ store.ts         # Lưu trữ JSON (userData)
│  │  ├─ types.ts         # Kiểu dữ liệu dùng chung
│  │  └─ automation/      # Engine tự động hóa (Playwright)
│  │     ├─ browser.ts    # Quản lý trình duyệt + giới hạn song song
│  │     ├─ actions.ts    # Thao tác Facebook (check live, like, comment...)
│  │     ├─ proxy.ts      # Kiểm tra proxy
│  │     └─ scheduler.ts  # Vòng lặp nuôi acc theo kế hoạch
│  ├─ preload/            # Cầu nối an toàn (contextBridge)
│  └─ renderer/           # Giao diện React
│     └─ src/
│        ├─ pages/        # Tổng quan, Tài khoản, Proxy, Tự động hóa, Nhật ký, Cài đặt
│        └─ components/   # Component dùng chung
└─ run.bat                # Khởi động bằng cách nhấp đúp (Windows)
```

---

## 🔧 Ghi chú kỹ thuật

- Dữ liệu được ghi tự động vào `%APPDATA%/BinCare/bincare-data.json` (Windows).
- Công cụ tự động hóa mô phỏng hành vi người dùng: cuộn trang ngẫu nhiên, di chuột, gõ phím từng ký tự, delay ngẫu nhiên — nhưng **không đảm bảo** tránh được phát hiện của Facebook.
- Nếu gặp lỗi "Không thể khởi động trình duyệt": hãy chắc chắn đã cài Google Chrome và bật *"Dùng Chrome hệ thống"* trong Cài đặt.
# BinCare-Fugalo
