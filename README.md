# BinCare 🪺

Ứng dụng desktop quản lý & **nuôi hàng loạt tài khoản Facebook** — tương tự các phần mềm như Maxcare.

Xây dựng bằng **Electron + React + TypeScript**, dùng **Playwright** để điều khiển trình duyệt thật: ưu tiên **Google Chrome**, không có thì dùng **Microsoft Edge**, cả hai đều không có thì **tự tải Chromium** kèm sẵn.

---

## ⚠️ Đọc trước khi dùng

- Việc vận hành nhiều tài khoản và tự động hóa thao tác **vi phạm Điều khoản dịch vụ Facebook**.
- Tài khoản có thể bị **checkpoint, hạn chế tính năng hoặc khóa vĩnh viễn** bất cứ lúc nào — hãy dùng có trách nhiệm và chấp nhận rủi ro.
- Công cụ này **không** né tránh hệ thống phát hiện của Facebook và **không** tự động đăng ký tạo tài khoản mới.
- Dữ liệu (acc, proxy, nhật ký) chỉ được lưu **cục bộ** trên máy bạn (trong thư mục `userData` của app).

---

## 🚀 Cài đặt & chạy

### Yêu cầu
- **Node.js 20 trở lên** — tải tại https://nodejs.org (bản LTS).
- **Google Chrome** (khuyên dùng) — app ưu tiên dùng Chrome đã cài trên máy; không có Chrome thì dùng Edge.
- Máy **không có Chrome/Edge**: app tự tải **Chromium** (~170 MB, chỉ 1 lần) — bật mặc định trong *Cài đặt → Trình duyệt*, có thể tắt hoặc bấm nút "Tải Chromium ngay" để tải thủ công.
- Không cần cài sẵn bất kỳ thư viện nào khác — mọi thứ được cài tự động.

### Cài đặt trên máy mới (clone từ Git)
```bash
git clone <địa-chỉ-repo>
cd BinCare-Fugalo
npm install          # cài thư viện (đã cấu hình mirror nhanh trong .npmrc)
npm run dev          # mở app
```

> 💡 Node mới (npm 11+) chặn script cài đặt theo mặc định — nếu chạy `npm install` thủ công, hãy chạy thêm
> `npm approve-scripts --all` sau đó. Cách đơn giản nhất vẫn là nhấp đúp **`run.bat`**.

File **`.npmrc`** đi kèm trong repo giúp cài đặt nhanh trên mọi máy:
registry dùng mirror npmmirror và Electron engine tải từ mirror thay vì GitHub.

### Cách 1 — Chạy script khởi động (khuyên dùng cho máy mới)

**Windows:** Nhấp đúp **`run.bat`** — tự cài thư viện lần đầu, tự kiểm tra/khôi phục Electron nếu thiếu, rồi mở app.

**macOS / Linux:** Mở terminal, chạy:
```bash
chmod +x run.sh
./run.sh
```
Tự cài thư viện lần đầu, tự kiểm tra Electron, rồi mở app.

> ⚠️ **Lưu ý cho máy mới**: Node.js bản mới (npm 11+, Node 26) có thể chặn script cài đặt của Electron
> hoặc không giải nén được binary — đó là lý do `npm run dev` trực tiếp sau `npm install` thỉnh thoảng báo
> lỗi "Electron engine is still missing". **Cách an toàn nhất: chạy `run.bat` (Windows) hoặc `./run.sh` (Mac/Linux)**
> — nó tự xử lý việc này. Nếu vẫn lỗi, gửi nội dung `bincare-run.log` cho người phát triển.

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
   - Số acc chạy song song (khuyên 1–4), delay ngẫu nhiên, chạy ẩn (headless), tự tải Chromium khi thiếu Chrome/Edge (mặc định bật), danh sách bình luận mẫu.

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
├─ run.bat                # Khởi động bằng cách nhấp đúp (Windows)
└─ run.sh                # Khởi động bằng terminal (macOS / Linux)
```

---

## 🔧 Ghi chú kỹ thuật

- Dữ liệu được ghi tự động vào thư mục dữ liệu của app:
  - **Windows:** `%APPDATA%/bincare/bincare-data.json`
  - **macOS:** `~/Library/Application Support/bincare/bincare-data.json`
  - **Linux:** `~/.config/bincare/bincare-data.json`
- Công cụ tự động hóa mô phỏng hành vi người dùng: cuộn trang ngẫu nhiên, di chuột, gõ phím từng ký tự, delay ngẫu nhiên — nhưng **không đảm bảo** tránh được phát hiện của Facebook.
- Nếu gặp lỗi "Không thể khởi động trình duyệt": hãy cài **Google Chrome** (macOS: kéo vào Applications, Linux: cài qua apt/snap), hoặc bật *"Tự tải Chromium"* trong Cài đặt → Trình duyệt rồi chạy lại app.
- Dữ liệu người dùng (acc, proxy, nhật ký, cài đặt) nằm trong thư mục dữ liệu của app trên từng máy, tách biệt với code — clone repo mới không làm mất dữ liệu.
