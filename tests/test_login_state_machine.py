#!/usr/bin/env python3
"""
Kiểm thử tích hợp cho Login State-Machine trên Camoufox thực tế:
1. Cookie chết -> clear_cookies() -> /login/ -> nhập user/pass -> 2FA App Approval
   ("Thử cách khác" -> "Ứng dụng xác thực" -> "Tiếp tục") -> 2FA TOTP (pyotp)
   -> Tin cậy thiết bị -> LIVE + trích xuất cookie mới.
2. PRE_AUTH_CAPTCHA -> dừng ngay với NEED_CAPTCHA + Debug Snapshot (không treo).
3. CHECKPOINT_956 -> dừng ngay với CHECKPOINT_956.
"""

from __future__ import annotations

import asyncio
import http.server
import shutil
import sys
import tempfile
import threading
import urllib.parse
from pathlib import Path

import pyotp

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

from browser_engine import (
    AccountConfig,
    AccountSessionStatus,
    CamoufoxEngine,
    SafeFBPage,
    login_state_machine,
)

# 160-bit Base32 secret hợp lệ để tránh InsecureSecretWarning của pyotp
TEST_TOTP_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"
TEST_UID = "1000777666555"


class _MockStateMachineHandler(http.server.BaseHTTPRequestHandler):
    scenario: str = "full_2fa"
    saw_dead_cookie: bool = False
    cleared_before_login: bool = False

    def _send_html(self, html: str, cookies: list[str] | None = None) -> None:
        data = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        for c in cookies or []:
            self.send_header("Set-Cookie", c)
        self.end_headers()
        self.wfile.write(data)

    def _redirect(self, location: str, cookies: list[str] | None = None) -> None:
        self.send_response(302)
        self.send_header("Location", location)
        for c in cookies or []:
            self.send_header("Set-Cookie", c)
        self.end_headers()

    def do_GET(self) -> None:
        cookie_hdr = self.headers.get("Cookie", "")
        path = urllib.parse.urlparse(self.path).path

        if path == "/" and self.scenario == "captcha":
            self._redirect("/two_factor/remember_browser?flow=pre_authentication")
            return

        if path == "/" and self.scenario == "cp956":
            self._redirect("/checkpoint/956")
            return

        if path == "/":
            if "c_user=" in cookie_hdr and "xs=fresh_xs" in cookie_hdr:
                self._send_html(
                    '<html><body><div role="navigation">Facebook</div><div role="main">Newsfeed LIVE</div></body></html>'
                )
                return
            if "xs=dead_xs" in cookie_hdr:
                _MockStateMachineHandler.saw_dead_cookie = True
            self._redirect("/login/")
            return

        if path == "/login/":
            if "xs=dead_xs" not in cookie_hdr:
                _MockStateMachineHandler.cleared_before_login = True
            self._send_html(
                """
                <html><body>
                <form method="POST" action="/login/">
                    <input name="email" placeholder="Email hoặc số điện thoại" />
                    <input name="pass" type="password" placeholder="Mật khẩu" />
                    <button name="login" type="submit">Đăng nhập</button>
                </form>
                </body></html>
                """
            )
            return

        if path == "/two_factor/remember_browser":
            self._send_html(
                """
                <html><body>
                <h1>Kiểm tra bảo mật</h1>
                <p>Nhập các ký tự bạn thấy để tiếp tục.</p>
                <iframe title="reCAPTCHA" src="about:blank"></iframe>
                </body></html>
                """
            )
            return

        if path == "/checkpoint/956":
            self._send_html(
                "<html><body><h1>Tài khoản của bạn đã bị khóa</h1><p>Checkpoint 956</p></body></html>"
            )
            return

        if path == "/two_step/approval":
            self._send_html(
                """
                <html><body>
                <h1>Kiểm tra thông báo trên thiết bị khác</h1>
                <button onclick="document.getElementById('methods').style.display='block'">Thử cách khác</button>
                <div id="methods" style="display:none">
                    <form method="POST" action="/two_step/choose">
                        <label><input type="radio" name="method" value="totp" /> Ứng dụng xác thực</label>
                        <button type="submit">Tiếp tục</button>
                    </form>
                </div>
                </body></html>
                """
            )
            return

        if path == "/two_step/code":
            self._send_html(
                """
                <html><body>
                <h1>Xác thực 2 yếu tố</h1>
                <p>Nhập mã gồm 6 chữ số từ ứng dụng xác thực.</p>
                <form method="POST" action="/two_step/code">
                    <input name="approvals_code" autocomplete="one-time-code" placeholder="Mã 6 chữ số" />
                    <button type="submit">Tiếp tục</button>
                </form>
                </body></html>
                """
            )
            return

        if path == "/trust_device":
            self._send_html(
                """
                <html><body>
                <h1>Tin cậy thiết bị này?</h1>
                <form method="POST" action="/trust_device">
                    <button type="submit">Tin cậy thiết bị này</button>
                </form>
                </body></html>
                """
            )
            return

        self._send_html("<html><body>Not Found</body></html>")

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length).decode("utf-8", errors="ignore")
        form = urllib.parse.parse_qs(body)
        path = urllib.parse.urlparse(self.path).path

        if path == "/login/":
            email = (form.get("email") or [""])[0]
            pw = (form.get("pass") or [""])[0]
            if email == TEST_UID and pw == "SecretPass123!":
                self._redirect("/two_step/approval")
            else:
                self._redirect("/login/")
            return

        if path == "/two_step/choose":
            self._redirect("/two_step/code")
            return

        if path == "/two_step/code":
            code = (form.get("approvals_code") or [""])[0].strip()
            totp = pyotp.TOTP(TEST_TOTP_SECRET)
            if totp.verify(code, valid_window=1):
                self._redirect("/trust_device")
            else:
                self._redirect("/two_step/code")
            return

        if path == "/trust_device":
            self._redirect(
                "/",
                cookies=[
                    f"c_user={TEST_UID}; Path=/",
                    "xs=fresh_xs_token_999; Path=/",
                ],
            )
            return

        self._redirect("/")

    def log_message(self, format: str, *args) -> None:
        return


def _start_server() -> tuple[http.server.ThreadingHTTPServer, int]:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockStateMachineHandler)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, port


async def run_tests() -> None:
    server, port = _start_server()
    base_url = f"http://127.0.0.1:{port}"
    tmp_root = Path(tempfile.mkdtemp(prefix="bincare-login-sm-test-"))
    profiles_dir = tmp_root / "profiles"
    debug_dir = tmp_root / "debug"

    try:
        engine = CamoufoxEngine(profiles_dir=profiles_dir, max_concurrent=1, headless=True)

        # Case 1: Full login flow (dead cookie -> clear_cookies -> user/pass -> 2FA App -> TOTP -> Trust -> LIVE)
        _MockStateMachineHandler.scenario = "full_2fa"
        _MockStateMachineHandler.saw_dead_cookie = False
        _MockStateMachineHandler.cleared_before_login = False

        acc_full = AccountConfig(
            uid=TEST_UID,
            fb_password="SecretPass123!",
            two_fa_secret=TEST_TOTP_SECRET,
            cookies=[{"name": "xs", "value": "dead_xs", "url": base_url}],
        )
        async with engine.open_context(acc_full, headless=True) as context:
            page = context.pages[0] if context.pages else await context.new_page()
            fb_page = SafeFBPage(page=page, uid=acc_full.uid, seed=7, debug_root=debug_dir)
            res = await login_state_machine(
                fb_page=fb_page,
                account=acc_full,
                max_steps=12,
                timeout_sec=60.0,
                headless=True,
                base_url=base_url,
            )
            assert res.ok and res.status == AccountSessionStatus.LIVE, f"Case 1 thất bại: {res}"
            assert _MockStateMachineHandler.cleared_before_login, "Cookie chết phải được xóa sạch trước khi login"
            cookie_names = {c.get("name") for c in res.cookies}
            assert {"c_user", "xs"}.issubset(cookie_names), f"Thiếu cookie phiên mới: {cookie_names}"
            print(f"[PASS] Case 1: Full State-Machine Login -> LIVE ({len(res.cookies)} cookies)")

        # Case 2: PRE_AUTH_CAPTCHA -> dừng ngay NEED_CAPTCHA (không treo)
        _MockStateMachineHandler.scenario = "captcha"
        acc_cap = AccountConfig(uid="1000222333444")
        async with engine.open_context(acc_cap, headless=True) as context:
            page = context.pages[0] if context.pages else await context.new_page()
            fb_page = SafeFBPage(page=page, uid=acc_cap.uid, seed=8, debug_root=debug_dir)
            res = await login_state_machine(
                fb_page=fb_page,
                account=acc_cap,
                max_steps=6,
                timeout_sec=30.0,
                headless=True,
                base_url=base_url,
            )
            assert not res.ok and res.status == AccountSessionStatus.NEED_CAPTCHA, f"Case 2 thất bại: {res}"
            assert res.debug_dir and Path(res.debug_dir).exists(), "Phải lưu debug snapshot khi NEED_CAPTCHA"
            print("[PASS] Case 2: PRE_AUTH_CAPTCHA -> dừng sạch NEED_CAPTCHA + Debug Snapshot")

        # Case 3: CHECKPOINT_956 -> dừng ngay CHECKPOINT_956
        _MockStateMachineHandler.scenario = "cp956"
        acc_cp = AccountConfig(uid="1000333444555")
        async with engine.open_context(acc_cp, headless=True) as context:
            page = context.pages[0] if context.pages else await context.new_page()
            fb_page = SafeFBPage(page=page, uid=acc_cp.uid, seed=9, debug_root=debug_dir)
            res = await login_state_machine(
                fb_page=fb_page,
                account=acc_cp,
                max_steps=6,
                timeout_sec=30.0,
                headless=True,
                base_url=base_url,
            )
            assert not res.ok and res.status == AccountSessionStatus.CHECKPOINT_956, f"Case 3 thất bại: {res}"
            print("[PASS] Case 3: CHECKPOINT_956 -> dừng ngay CHECKPOINT_956")

        print("\n=== TẤT CẢ BÀI TEST LOGIN STATE-MACHINE ĐỀU PASS ===")
    finally:
        server.shutdown()
        shutil.rmtree(tmp_root, ignore_errors=True)


if __name__ == "__main__":
    asyncio.run(run_tests())
