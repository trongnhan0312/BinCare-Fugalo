#!/usr/bin/env python3
"""
Kiểm thử toàn diện cho Phase 3 (`python/recovery/`):
1. extract_fb_otp_code: tách chính xác mã OTP 6-8 số từ nhiều định dạng email Facebook
2. MicrosoftGraphOAuth2MailClient & WebmailApiOtpClient qua mock HTTP server
3. Auto-Backup nguyên tử (`capture_live_backup` + `save_backup_snapshot`)
4. recover_checkpoint_956 end-to-end trên Camoufox (Bắt đầu -> Email OTP -> Đổi mật khẩu -> LIVE)
5. recover_checkpoint_282 dừng sạch NEED_CAPTCHA khi gặp CAPTCHA (không vượt tự động)
"""

from __future__ import annotations

import asyncio
import http.server
import json
import shutil
import sys
import tempfile
import threading
import time
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

from browser_engine import AccountConfig, AccountSessionStatus, CamoufoxEngine, SafeFBPage
from recovery import (
    MicrosoftGraphOAuth2MailClient,
    WebmailApiOtpClient,
    capture_live_backup,
    extract_fb_otp_code,
    generate_strong_password,
    recover_checkpoint_282,
    recover_checkpoint_956,
    save_backup_snapshot,
)

TEST_UID = "1000666555444"
EXPECTED_OTP = "849271"


class _MockRecoveryServerHandler(http.server.BaseHTTPRequestHandler):
    def _send_html(self, html: str, cookies: list[str] | None = None) -> None:
        raw = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        for c in cookies or []:
            self.send_header("Set-Cookie", c)
        self.end_headers()
        self.wfile.write(raw)

    def _send_json(self, payload: dict) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _redirect(self, loc: str, cookies: list[str] | None = None) -> None:
        self.send_response(302)
        self.send_header("Location", loc)
        for c in cookies or []:
            self.send_header("Set-Cookie", c)
        self.end_headers()

    def do_GET(self) -> None:
        path = urllib.parse.urlparse(self.path).path
        now_ts = time.time()

        # 1. Mock Microsoft Graph Messages API
        if path == "/graph/messages":
            if self.headers.get("Authorization") != "Bearer mock_access_token":
                self.send_response(401)
                self.end_headers()
                return
            self._send_json(
                {
                    "value": [
                        {
                            "from": {"emailAddress": {"address": "security@facebookmail.com"}},
                            "subject": f"FB-{EXPECTED_OTP} là mã xác nhận Facebook của bạn",
                            "body": {"content": f"<html><body>Nhập mã này: {EXPECTED_OTP}</body></html>"},
                            "receivedDateTime": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now_ts)),
                        }
                    ]
                }
            )
            return

        # 2. Mock Webmail Clone API
        if path == "/webmail/inbox":
            self._send_json(
                {
                    "messages": [
                        {
                            "from": "security@facebookmail.com",
                            "subject": "Mã xác minh tài khoản Facebook",
                            "text": f"Mã xác nhận của bạn là {EXPECTED_OTP}. Không chia sẻ cho ai.",
                            "timestamp": now_ts,
                        }
                    ]
                }
            )
            return

        # 3. Mock Checkpoint 956 flow
        if path == "/checkpoint/956":
            self._send_html(
                """
                <html><body>
                <h1>Tài khoản của bạn đã bị khóa (956)</h1>
                <form method="GET" action="/checkpoint/956/choose">
                    <button type="submit">Bắt đầu</button>
                </form>
                </body></html>
                """
            )
            return

        if path == "/checkpoint/956/choose":
            self._send_html(
                """
                <html><body>
                <h1>Xác nhận danh tính</h1>
                <form method="POST" action="/checkpoint/956/choose">
                    <label><input type="radio" name="opt" value="email" /> Nhận mã qua email</label>
                    <button type="submit">Tiếp tục</button>
                </form>
                </body></html>
                """
            )
            return

        if path == "/checkpoint/956/otp":
            self._send_html(
                """
                <html><body>
                <h1>Nhập mã từ email</h1>
                <form method="POST" action="/checkpoint/956/otp">
                    <input name="code" placeholder="Nhập mã 6 chữ số" />
                    <button type="submit">Gửi</button>
                </form>
                </body></html>
                """
            )
            return

        if path == "/checkpoint/956/newpass":
            self._send_html(
                """
                <html><body>
                <h1>Tạo mật khẩu mới</h1>
                <form method="POST" action="/checkpoint/956/newpass">
                    <input name="password_new" type="password" placeholder="Mật khẩu mới" />
                    <button type="submit">Lưu thay đổi</button>
                </form>
                </body></html>
                """
            )
            return

        if path == "/feed":
            self._send_html(
                '<html><head><title>Nguyen Van A</title></head><body><div role="navigation">Facebook</div><div role="main">Feed LIVE</div></body></html>'
            )
            return

        # 4. Mock Checkpoint 282 với CAPTCHA
        if path == "/checkpoint/282":
            self._send_html(
                """
                <html><body>
                <h1>Chúng tôi đã tạm ngưng tài khoản của bạn (282)</h1>
                <p>Vui lòng nhập các ký tự bạn thấy để tiếp tục.</p>
                <iframe title="reCAPTCHA" src="about:blank"></iframe>
                </body></html>
                """
            )
            return

        self._send_html("<html><body>404</body></html>")

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length).decode("utf-8", errors="ignore")
        form = urllib.parse.parse_qs(body)
        path = urllib.parse.urlparse(self.path).path

        if path == "/oauth2/token":
            self._send_json({"access_token": "mock_access_token", "expires_in": 3600})
            return

        if path == "/checkpoint/956/choose":
            self._redirect("/checkpoint/956/otp")
            return

        if path == "/checkpoint/956/otp":
            code = (form.get("code") or [""])[0].strip()
            if code == EXPECTED_OTP:
                self._redirect("/checkpoint/956/newpass")
            else:
                self._redirect("/checkpoint/956/otp")
            return

        if path == "/checkpoint/956/newpass":
            new_pw = (form.get("password_new") or [""])[0]
            if len(new_pw) >= 12:
                self._redirect(
                    "/feed",
                    cookies=[
                        f"c_user={TEST_UID}; Path=/",
                        "xs=recovered_xs_token_2026; Path=/",
                    ],
                )
            else:
                self._redirect("/checkpoint/956/newpass")
            return

        self._redirect("/")

    def log_message(self, format: str, *args) -> None:
        return


def _start_server() -> tuple[http.server.ThreadingHTTPServer, int]:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockRecoveryServerHandler)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, port


def test_otp_regex_and_password() -> None:
    assert extract_fb_otp_code("FB-739201 là mã xác nhận Facebook của bạn", "") == "739201"
    assert extract_fb_otp_code("Security alert", "<html><p>Your confirmation code is 55201948</p></html>") == "55201948"
    assert extract_fb_otp_code("381920 is your Facebook recovery code", "Copyright 2026 Meta") == "381920"
    assert extract_fb_otp_code("Tin tức", "Không có mã nào ở đây cả") is None

    pw = generate_strong_password(16)
    assert len(pw) == 16 and any(c.isupper() for c in pw) and any(c.isdigit() for c in pw)
    print("[PASS] extract_fb_otp_code & generate_strong_password")


async def test_mail_clients_and_checkpoint_flows() -> None:
    server, port = _start_server()
    base_url = f"http://127.0.0.1:{port}"
    tmp_root = Path(tempfile.mkdtemp(prefix="bincare-recovery-test-"))
    profiles_dir = tmp_root / "profiles"
    backups_dir = tmp_root / "backups"
    debug_dir = tmp_root / "debug"

    try:
        # 1. Test MicrosoftGraphOAuth2MailClient
        graph_client = MicrosoftGraphOAuth2MailClient(
            client_id="mock-client-id",
            refresh_token="mock-refresh-token",
            token_url=f"{base_url}/oauth2/token",
            graph_messages_url=f"{base_url}/graph/messages",
            uid=TEST_UID,
        )
        otp_graph = await graph_client.fetch_fb_otp(timeout_sec=10.0)
        assert otp_graph == EXPECTED_OTP, f"Graph OTP sai: {otp_graph}"
        print(f"[PASS] MicrosoftGraphOAuth2MailClient trích xuất OTP={otp_graph}")

        # 2. Test WebmailApiOtpClient
        webmail_client = WebmailApiOtpClient(
            endpoint_url=f"{base_url}/webmail/inbox",
            email_address="acc@fviainboxes.com",
            uid=TEST_UID,
        )
        otp_webmail = await webmail_client.fetch_fb_otp(timeout_sec=10.0)
        assert otp_webmail == EXPECTED_OTP, f"Webmail OTP sai: {otp_webmail}"
        print(f"[PASS] WebmailApiOtpClient trích xuất OTP={otp_webmail}")

        # 3. Test Checkpoint 956 end-to-end + Auto-Backup trên Camoufox thực tế
        engine = CamoufoxEngine(profiles_dir=profiles_dir, max_concurrent=1, headless=True)
        account = AccountConfig(uid=TEST_UID, email="acc@fviainboxes.com")

        async with engine.open_context(account, headless=True) as context:
            page = context.pages[0] if context.pages else await context.new_page()
            fb_page = SafeFBPage(page=page, uid=TEST_UID, seed=11, debug_root=debug_dir)

            await fb_page.safe_goto(f"{base_url}/checkpoint/956")
            cp956_res = await recover_checkpoint_956(
                fb_page=fb_page,
                account=account,
                mail_client=webmail_client,
                max_steps=10,
                timeout_sec=45.0,
                include_all_cookies=True,
            )
            assert cp956_res.ok and cp956_res.status == AccountSessionStatus.LIVE, f"CP956 thất bại: {cp956_res}"
            assert cp956_res.new_password and len(cp956_res.new_password) >= 12
            assert any(c.get("name") == "c_user" for c in cp956_res.cookies)
            print(f"[PASS] recover_checkpoint_956 -> LIVE (đổi mật khẩu mới & lưu {len(cp956_res.cookies)} cookies)")

            # Auto-Backup khi LIVE
            snap = await capture_live_backup(fb_page, uid=TEST_UID, email=account.email, include_all_cookies=True)
            saved_path = save_backup_snapshot(snap, backups_dir)
            assert saved_path.exists()
            saved_data = json.loads(saved_path.read_text(encoding="utf-8"))
            assert saved_data["uid"] == TEST_UID and saved_data["display_name"] == "Nguyen Van A"
            print(f"[PASS] Auto-Backup nguyên tử lưu thành công: {saved_path.name}")

            # 4. Test Checkpoint 282 với CAPTCHA -> dừng sạch NEED_CAPTCHA
            await fb_page.safe_goto(f"{base_url}/checkpoint/282")
            cp282_res = await recover_checkpoint_282(
                fb_page=fb_page,
                account=account,
                headless=True,
                max_steps=4,
                timeout_sec=20.0,
            )
            assert not cp282_res.ok and cp282_res.status == AccountSessionStatus.NEED_CAPTCHA, f"CP282 sai: {cp282_res}"
            assert cp282_res.debug_dir and Path(cp282_res.debug_dir).exists()
            print("[PASS] recover_checkpoint_282 -> dừng sạch NEED_CAPTCHA + Debug Snapshot")

        print("\n=== TẤT CẢ BÀI TEST PHASE 3 (RECOVERY & AUTO-BACKUP) ĐỀU PASS ===")
    finally:
        server.shutdown()
        shutil.rmtree(tmp_root, ignore_errors=True)


def main() -> None:
    test_otp_regex_and_password()
    asyncio.run(test_mail_clients_and_checkpoint_flows())


if __name__ == "__main__":
    main()
