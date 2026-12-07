---
name: fb-scenario-scheduler
description: Kịch bản nuôi tài khoản theo giai đoạn (Warm-up Stages), bộ trộn hành động, Rate Limiter theo ngày/giờ, Cooldown khi Action Blocked, Content Engine (Spintax/AI) và lịch chạy tự động.
---

# Scenario Engine & Scheduler (`fb-scenario-scheduler`)

Skill này quy định kiến trúc nuôi tài khoản tự nhiên, kiểm soát tần suất an toàn và lập lịch chạy tự động trong `python/scenarios/` và `src/main/automation/scheduler.ts`.

## 1. Giai đoạn nuôi tài khoản (Warm-up Stages)
Mỗi tài khoản được gán giai đoạn theo tuổi nuôi (hoặc cấu hình nhóm):
- **Stage 1 (Ngày 1–3 — Nick mới):** Chỉ lướt Newsfeed, xem Watch/Reels, mở Thông báo. **Tuyệt đối không** spam comment, share hoặc join nhiều nhóm.
- **Stage 2 (Ngày 4–7 — Làm ấm):** Mở thêm thả cảm xúc (`safe_hover` Like/Love/Haha), tìm kiếm từ khóa, xem trang cá nhân/bạn bè gợi ý, tham gia nhóm với hạn mức thấp.
- **Stage 3 (Trên 7 ngày — Nick cứng):** Mở toàn bộ kịch bản tương tác, seeding bài viết/livestream, bình luận, chia sẻ nhóm theo hạn mức cấu hình.

## 2. Bộ trộn hành động & Rate Limiter an toàn
- **Action Shuffler:** Xáo trộn thứ tự các tác vụ hợp lệ trong mỗi phiên theo `rng` riêng của UID và chèn khoảng nghỉ ngẫu nhiên giữa từng thao tác.
- **Rate Limiter theo UID:** Lưu bộ đếm hành động theo ngày/giờ (`likes`, `comments`, `shares`, `joins`) cho từng UID. Khi chạm ngưỡng tối đa -> tự động bỏ qua loại hành động đó trong phần còn lại của khung thời gian.
- **Bảo vệ khi gặp `ACTION_BLOCKED`:** Nếu `SafeFBPage.global_guard()` phát hiện `ACTION_BLOCKED` -> dừng ngay kịch bản tương tác của UID đó, ghi nhận trạng thái `COOLDOWN` (mặc định nghỉ 24 giờ) để tránh bị khóa nặng hơn.

## 3. Content Engine
- **Spintax đa tầng:** Giải mã `{A|B|{C|D}}` bằng `parse_spintax()` trước khi nhập qua `SafeFBPage.safe_type`.
- **Media ngẫu nhiên:** Hỗ trợ chọn ảnh ngẫu nhiên từ thư mục ảnh người dùng chỉ định để đính kèm bài đăng/bình luận.
- **Interface `AICommentGenerator` (tùy chọn):** Cho phép tích hợp model LLM đọc ngữ cảnh bài viết/tiêu đề để sinh nội dung bình luận tự nhiên, không trùng lặp; có fallback về mẫu Spintax khi tắt AI hoặc lỗi mạng.

## 4. Lịch chạy tự động (Scheduler)
- Hỗ trợ lập lịch theo khung giờ cố định hoặc lặp lại nhiều ngày cho từng nhóm tài khoản (Category/Folder).
- Sử dụng `AbortController` / `asyncio.Event` để dừng sạch toàn bộ phiên đang chạy mà không gây đơ giao diện Electron hay rò rỉ tiến trình trình duyệt.
