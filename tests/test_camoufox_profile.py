"""
Kiểm thử độc lập cho CamoufoxEngine & Facebook Helpers:
1. Mở 1 UID giả lập lần 1 -> xác nhận tạo đủ profiles/{uid}/browser_data/ và fingerprint.json chứa CAMOU_*.
2. Ghi cookie phiên vào trình duyệt -> đóng sạch context.
3. Mở lại chính UID đó lần 2 -> xác nhận dùng lại 100% biến CAMOU_* từ fingerprint.json và giữ nguyên cookie phiên.
4. Kiểm thử Cookie Injector, 2FA TOTP (pyotp) và Session/Checkpoint Detector.
"""

from __future__ import annotations

import asyncio
import http.server
import json
import sys
import tempfile
import threading
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR / "python"))

from browser_engine import (
    AccountConfig,
    AccountSessionStatus,
    CamoufoxEngine,
    detect_session_status,
    generate_totp,
    parse_cookie_string,
)


def _start_local_test_server() -> tuple[http.server.HTTPServer, str]:
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            if self.path == "/set-session":
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Set-Cookie", "bincare_session=persisted_token_123; Path=/; Max-Age=3600")
                self.end_headers()
                self.wfile.write(b"<html><body><h1>Session Set</h1></body></html>")
            elif self.path == "/check-session":
                cookie_hdr = self.headers.get("Cookie", "")
                self.send_response(200)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.end_headers()
                self.wfile.write(cookie_hdr.encode("utf-8"))
            else:
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.end_headers()
                self.wfile.write(b'<html><body><div role="main">OK</div></body></html>')

        def log_message(self, format: str, *args: object) -> None:
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{port}"


def test_helpers() -> None:
    cookies = parse_cookie_string("c_user=100094272315544; xs=abc123; datr=xyz; Path=/; Secure")
    assert len(cookies) == 3, f"Kỳ vọng 3 cookie, nhận {len(cookies)}"
    assert cookies[0]["domain"] == ".facebook.com"
    assert cookies[0]["path"] == "/"

    code = generate_totp("jbsw y3dp ehpk 3pxp")
    assert len(code) == 6 and code.isdigit(), f"Mã TOTP không hợp lệ: {code}"
    print(f"[PASS] Helpers: parse_cookie_string + generate_totp (code={code})")


async def test_camoufox_profile_persistence() -> None:
    server, base_url = _start_local_test_server()
    try:
        with tempfile.TemporaryDirectory(prefix="bincare_camoufox_test_") as tmp_dir:
            profiles_dir = Path(tmp_dir) / "profiles"
            uid = "100094272315544"
            engine = CamoufoxEngine(profiles_dir=profiles_dir, max_concurrent=2, headless=True)
            account = AccountConfig(uid=uid)

            # ---- LẦN MỞ 1: tạo browser_data/ + fingerprint.json và thiết lập cookie phiên ----
            async with engine.open_context(account, headless=True) as ctx1:
                page1 = ctx1.pages[0] if ctx1.pages else await ctx1.new_page()
                await page1.goto(f"{base_url}/set-session", wait_until="domcontentloaded", timeout=30_000)
                status = await detect_session_status(page1)
                assert status == AccountSessionStatus.UNKNOWN

            browser_data_dir = engine.get_browser_data_dir(uid)
            fp_file = engine.get_fingerprint_file(uid)
            assert browser_data_dir.is_dir(), "Thiếu thư mục profiles/{uid}/browser_data/"
            assert fp_file.is_file(), "Thiếu file profiles/{uid}/fingerprint.json"

            saved_fp_1 = json.loads(fp_file.read_text(encoding="utf-8"))
            camou_env_1 = saved_fp_1.get("camou_env", {})
            assert any(k.startswith("CAMOU_") for k in camou_env_1), "fingerprint.json phải chứa biến CAMOU_*"
            print(f"[PASS] Lần 1: Đã tạo browser_data/ + fingerprint.json ({len(camou_env_1)} khóa CAMOU_*)")

            # ---- LẦN MỞ 2: nạp lại đúng CAMOU_* cũ và kiểm tra cookie phiên vẫn được giữ nguyên ----
            opts_2, reused = engine.get_or_create_profile_options(uid=uid, headless=True)
            assert reused is True, "Lần mở 2 bắt buộc phải nạp lại fingerprint cũ"
            for k, v in camou_env_1.items():
                assert opts_2["env"].get(k) == v, f"Biến {k} bị thay đổi ở lần mở 2!"

            async with engine.open_context(account, headless=True) as ctx2:
                page2 = ctx2.pages[0] if ctx2.pages else await ctx2.new_page()
                await page2.goto(f"{base_url}/check-session", wait_until="domcontentloaded", timeout=30_000)
                body = (await page2.locator("body").inner_text()).strip()
                assert "bincare_session=persisted_token_123" in body, f"Cookie phiên không được giữ lại: {body!r}"

            print("[PASS] Lần 2: Đã tái sử dụng đúng 100% CAMOU_* và giữ nguyên cookie phiên trong browser_data/")
    finally:
        server.shutdown()


async def main() -> None:
    test_helpers()
    await test_camoufox_profile_persistence()
    print("\n=== TẤT CẢ KIỂM THỬ CAMOUFOX ENGINE ĐỀU PASS ===")


if __name__ == "__main__":
    asyncio.run(main())
