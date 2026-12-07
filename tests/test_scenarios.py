#!/usr/bin/env python3
"""
Kiểm thử toàn diện cho Phase 4 (`python/scenarios/`):
1. Warm-up Stages 1/2/3 + Action Shuffler
2. AccountRateLimiter (hạn mức giờ/ngày, lưu JSON nguyên tử, kích hoạt COOLDOWN 24h khi ACTION_BLOCKED)
3. Content Engine (Spintax, OpenAI-compatible AI Comment + fallback Spintax, pick_random_media)
4. ScenarioScheduler (chạy đúng khung giờ/thứ trong tuần, không chạy trùng ngày)
5. scan_uids_from_page trên Camoufox thực tế với trang mock bài viết/nhóm
"""

from __future__ import annotations

import asyncio
import http.server
import json
import random
import shutil
import sys
import tempfile
import threading
import time
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

from browser_engine import AccountConfig, CamoufoxEngine, SafeFBPage
from scenarios import (
    AccountRateLimiter,
    ActionLimit,
    OpenAICompatibleCommentGenerator,
    ScenarioScheduler,
    ScheduledJob,
    SpintaxCommentGenerator,
    WarmupStage,
    build_shuffled_scenario,
    determine_warmup_stage,
    extract_uids_from_hrefs,
    pick_random_media,
    scan_uids_from_page,
)


class _MockPhase4Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        if self.path == "/group/members":
            html = """
            <html><body>
                <a href="https://www.facebook.com/profile.php?id=1000111111111">User 1</a>
                <a href="/groups/999/user/1000222222222/">User 2</a>
                <a href="https://www.facebook.com/people/Tran-B/1000333333333/">User 3</a>
                <a href="https://www.facebook.com/profile.php?id=1000111111111">User 1 Duplicate</a>
                <a href="https://www.facebook.com/help">Non-UID Link</a>
            </body></html>
            """
            raw = html.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        self.send_response(404)
        self.end_headers()

    def do_POST(self) -> None:
        if self.path == "/v1/chat/completions":
            payload = {"choices": [{"message": {"content": "Bài viết chia sẻ rất hữu ích, cảm ơn bạn nhiều!"}}]}
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        self.send_response(500)
        self.end_headers()

    def log_message(self, format: str, *args) -> None:
        return


def _start_server() -> tuple[http.server.ThreadingHTTPServer, int]:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockPhase4Handler)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, port


def test_warmup_and_rate_limiter_and_media() -> None:
    assert determine_warmup_stage(2) == WarmupStage.STAGE_1_NEW
    assert determine_warmup_stage(5) == WarmupStage.STAGE_2_WARMING
    assert determine_warmup_stage(14) == WarmupStage.STAGE_3_MATURE

    requested = [
        {"type": "view_feed"},
        {"type": "like_post"},
        {"type": "comment_post", "text": "{Hay|Tuyệt}"},
        {"type": "join_group", "groupUrl": "https://facebook.com/groups/1"},
        {"type": "watch_reels"},
    ]
    s1 = [a["type"] for a in build_shuffled_scenario(WarmupStage.STAGE_1_NEW, requested, seed=1)]
    assert set(s1) == {"view_feed", "watch_reels"}, f"Stage 1 chỉ được phép xem nhẹ: {s1}"
    s2 = [a["type"] for a in build_shuffled_scenario(WarmupStage.STAGE_2_WARMING, requested, seed=2)]
    assert "comment_post" not in s2 and "like_post" in s2
    s3 = [a["type"] for a in build_shuffled_scenario(WarmupStage.STAGE_3_MATURE, requested, seed=3)]
    assert len(s3) == 5
    print("[PASS] Warm-up Stages 1/2/3 & Action Shuffler lọc/trộn chính xác")

    # Test AccountRateLimiter + Persistence + Cooldown
    tmp_dir = Path(tempfile.mkdtemp(prefix="bincare-rl-test-"))
    try:
        state_path = tmp_dir / "rate_limits.json"
        custom_limits = {
            3: {"like_post": ActionLimit(per_hour=2, per_day=3)},
        }
        rl = AccountRateLimiter(state_file=state_path, stage_limits=custom_limits)
        now = time.time()
        assert rl.can_perform("u1", "like_post", stage=3, now=now)[0]
        rl.record_action("u1", "like_post", now=now)
        rl.record_action("u1", "like_post", now=now + 1)
        ok_third, reason = rl.can_perform("u1", "like_post", stage=3, now=now + 2)
        assert not ok_third and "giới hạn giờ" in reason

        # Reload từ file JSON
        rl2 = AccountRateLimiter(state_file=state_path, stage_limits=custom_limits)
        assert not rl2.can_perform("u1", "like_post", stage=3, now=now + 3)[0]

        # Trigger Cooldown 24h khi ACTION_BLOCKED
        rl2.trigger_cooldown("u1", hours=24.0, reason="ACTION_BLOCKED", now=now + 10)
        in_cd, rem = rl2.is_in_cooldown("u1", now=now + 11)
        assert in_cd and rem > 23 * 3600
        assert not rl2.can_perform("u1", "view_feed", stage=3, now=now + 11)[0]
        print("[PASS] AccountRateLimiter: giới hạn giờ/ngày, lưu bền vững & Cooldown 24h")

        # Test pick_random_media
        media_dir = tmp_dir / "media"
        media_dir.mkdir()
        (media_dir / "a.jpg").write_bytes(b"fakejpg")
        (media_dir / "note.txt").write_text("ignore", encoding="utf-8")
        picked = pick_random_media(media_dir, rng=random.Random(1))
        assert picked is not None and picked.name == "a.jpg"
        print("[PASS] pick_random_media chỉ chọn tệp ảnh hợp lệ")
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


async def test_content_scheduler_and_uid_scanner() -> None:
    server, port = _start_server()
    base_url = f"http://127.0.0.1:{port}"
    tmp_root = Path(tempfile.mkdtemp(prefix="bincare-p4-test-"))
    profiles_dir = tmp_root / "profiles"

    try:
        # 1. Content Engine: Spintax + AI Comment + Fallback
        spintax_gen = SpintaxCommentGenerator()
        c1 = await spintax_gen.generate("post", "{Chào|Hi} {bạn|shop}", rng=random.Random(42))
        assert "{" not in c1

        ai_gen = OpenAICompatibleCommentGenerator(api_key="test-key", base_url=f"{base_url}/v1", uid="u1")
        c2 = await ai_gen.generate("Bài viết hướng dẫn chăm sóc cây", "fallback", rng=random.Random(42))
        assert "hữu ích" in c2

        ai_fallback = OpenAICompatibleCommentGenerator(api_key="test-key", base_url=f"{base_url}/bad", uid="u1")
        c3 = await ai_fallback.generate("post", "{Tuyệt vời|Quá hay}", rng=random.Random(42))
        assert c3 in ("Tuyệt vời", "Quá hay")
        print("[PASS] Content Engine: Spintax + AI Comment + Fallback tự động")

        # 2. ScenarioScheduler
        sched = ScenarioScheduler(poll_interval_sec=1.0)
        sched.add_job(ScheduledJob(job_id="morning_warm", category="NickMoi", hour=9, minute=30, days_of_week={0, 2, 4}))
        ran: list[str] = []

        async def _runner(job: ScheduledJob) -> None:
            ran.append(job.job_id)

        # Thứ 2 09:35 -> chạy 1 lần
        mon_0935 = datetime(2026, 12, 7, 9, 35)
        assert await sched.tick(_runner, now=mon_0935) == ["morning_warm"]
        # Chạy lại trong cùng ngày -> bỏ qua
        assert await sched.tick(_runner, now=datetime(2026, 12, 7, 10, 0)) == []
        # Thứ 3 không nằm trong days_of_week -> bỏ qua
        assert await sched.tick(_runner, now=datetime(2026, 12, 8, 9, 35)) == []
        assert ran == ["morning_warm"]
        print("[PASS] ScenarioScheduler kích hoạt đúng khung giờ/ngày & không chạy trùng")

        # 3. UID Scanner (unit + real Camoufox)
        uids_unit = extract_uids_from_hrefs(
            ["/profile.php?id=1000123456789", "/user/1000987654321/", "/profile.php?id=1000123456789"]
        )
        assert uids_unit == ["1000123456789", "1000987654321"]

        engine = CamoufoxEngine(profiles_dir=profiles_dir, max_concurrent=1, headless=True)
        account = AccountConfig(uid="1000555444333")
        async with engine.open_context(account, headless=True) as context:
            page = context.pages[0] if context.pages else await context.new_page()
            fb_page = SafeFBPage(page=page, uid=account.uid, seed=99)
            scanned = await scan_uids_from_page(fb_page, f"{base_url}/group/members", max_scrolls=1, max_uids=50)
            assert scanned == ["1000111111111", "1000222222222", "1000333333333"], f"UIDs sai: {scanned}"
            print(f"[PASS] scan_uids_from_page trên Camoufox quét chính xác {len(scanned)} UID duy nhất")

        print("\n=== TẤT CẢ BÀI TEST PHASE 4 (SCENARIOS & SCHEDULER) ĐỀU PASS ===")
    finally:
        server.shutdown()
        shutil.rmtree(tmp_root, ignore_errors=True)


def main() -> None:
    test_warmup_and_rate_limiter_and_media()
    asyncio.run(test_content_scheduler_and_uid_scanner())


if __name__ == "__main__":
    main()
