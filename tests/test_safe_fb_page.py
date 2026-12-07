#!/usr/bin/env python3
"""
Kiểm thử tích hợp cho SafeFBPage (DOMController), Spintax, detect_health,
debug snapshot, và xử lý BrowserClosedError / StopRequestedError trên Camoufox thực tế.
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
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

from browser_engine import (
    AccountConfig,
    AccountSessionStatus,
    BrowserClosedError,
    CamoufoxEngine,
    LocatorSpec,
    SafeFBPage,
    StopRequestedError,
    parse_spintax,
)

ROUTES: dict[str, str] = {
    "/checkpoint/956": """
        <html><body><h1>Tài khoản của bạn đã bị khóa</h1>
        <p>Chúng tôi thấy hoạt động bất thường trên tài khoản của bạn. /checkpoint/956</p></body></html>
    """,
    "/checkpoint/282": """
        <html><body><h1>Chúng tôi đã tạm ngưng tài khoản của bạn</h1>
        <p>Bạn còn 180 ngày để phản đối quyết định. /checkpoint/282</p></body></html>
    """,
    "/captcha": """
        <html><body><h1>Kiểm tra bảo mật</h1>
        <p>Vui lòng nhập các ký tự bạn thấy bên dưới để tiếp tục.</p>
        <iframe src="about:blank" title="reCAPTCHA"></iframe></body></html>
    """,
    "/action-blocked": """
        <html><body><div role="dialog">
        <h2>Tạm thời bị chặn</h2>
        <p>Bạn tạm thời bị chặn tính năng này. Vui lòng thử lại sau.</p>
        </div></body></html>
    """,
    "/two-factor-code": """
        <html><body><h1>Xác thực hai yếu tố</h1>
        <p>Nhập mã gồm 6 chữ số từ ứng dụng xác thực.</p>
        <input name="approvals_code" type="text" placeholder="Mã 6 chữ số" />
        <button type="submit">Tiếp tục</button></body></html>
    """,
    "/two-factor-app": """
        <html><body><h1>Kiểm tra thông báo trên thiết bị khác</h1>
        <p>Hãy phê duyệt đăng nhập này từ thiết bị khác.</p>
        <button>Thử cách khác</button></body></html>
    """,
    "/login": """
        <html><body>
        <form><input name="email" placeholder="Email hoặc số điện thoại" />
        <input name="pass" type="password" placeholder="Mật khẩu" />
        <button name="login" type="submit">Đăng nhập</button></form>
        </body></html>
    """,
    "/feed": """
        <html><body>
        <div role="navigation" aria-label="Facebook">Home</div>
        <div role="article">
            <p>Bài viết mẫu kiểm thử</p>
            <button aria-label="Thích">Thích</button>
            <div role="textbox" contenteditable="true" aria-label="Viết bình luận"></div>
        </div>
        <input id="plain-input" type="text" placeholder="Nhập ghi chú" />
        </body></html>
    """,
}


class _MockFBHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        html = ROUTES.get(self.path, "<html><body>OK</body></html>")
        data = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, format: str, *args) -> None:
        return


def _start_mock_server() -> tuple[http.server.ThreadingHTTPServer, int]:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockFBHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port


def test_spintax() -> None:
    rng1 = random.Random(12345)
    rng2 = random.Random(12345)
    template = "{Chào|Hi} {bạn {ơi|nhé}|mọi người} 🔥"
    out1 = parse_spintax(template, rng1)
    out2 = parse_spintax(template, rng2)
    assert out1 == out2, f"Seeded spintax phải nhất quán: {out1!r} != {out2!r}"
    assert "{" not in out1 and "}" not in out1, f"Spintax chưa được giải hết: {out1!r}"
    print(f"[PASS] parse_spintax: {out1}")


async def test_safe_fb_page_runtime() -> None:
    server, port = _start_mock_server()
    tmp_root = Path(tempfile.mkdtemp(prefix="bincare-safepage-test-"))
    profiles_dir = tmp_root / "profiles"
    debug_dir = tmp_root / "debug"
    base_url = f"http://127.0.0.1:{port}"

    try:
        engine = CamoufoxEngine(profiles_dir=profiles_dir, max_concurrent=1, headless=True)
        account = AccountConfig(uid="1000888777666")

        async with engine.open_context(account, headless=True) as context:
            page = context.pages[0] if context.pages else await context.new_page()
            stop_event = asyncio.Event()
            fb_page = SafeFBPage(
                page=page,
                uid=account.uid,
                seed=42,
                stop_event=stop_event,
                debug_root=debug_dir,
            )

            # 1. Kiểm thử detect_health trên các trang trạng thái
            cases = [
                ("/checkpoint/956", AccountSessionStatus.CHECKPOINT_956),
                ("/checkpoint/282", AccountSessionStatus.CHECKPOINT_282),
                ("/captcha", AccountSessionStatus.PRE_AUTH_CAPTCHA),
                ("/action-blocked", AccountSessionStatus.ACTION_BLOCKED),
                ("/two-factor-code", AccountSessionStatus.TWO_FACTOR_CODE_INPUT),
                ("/two-factor-app", AccountSessionStatus.TWO_FACTOR_APP_APPROVAL),
                ("/login", AccountSessionStatus.LOGGED_OUT),
            ]
            for route, expected in cases:
                await fb_page.safe_goto(f"{base_url}{route}")
                got = await fb_page.detect_health()
                assert got == expected, f"Route {route}: kỳ vọng {expected.value}, nhận {got.value}"
            print("[PASS] detect_health nhận diện chính xác 7/7 trạng thái bảo mật/đăng nhập")

            # 2. Kiểm thử trạng thái LIVE (cookie c_user + xs + /feed)
            await context.add_cookies(
                [
                    {"name": "c_user", "value": account.uid, "url": base_url},
                    {"name": "xs", "value": "test_xs_token_123", "url": base_url},
                ]
            )
            await fb_page.safe_goto(f"{base_url}/feed")
            live_state = await fb_page.detect_health()
            assert live_state == AccountSessionStatus.LIVE, f"Kỳ vọng LIVE, nhận {live_state.value}"
            print("[PASS] detect_health nhận diện LIVE khi có cookie c_user + xs")

            # 3. Kiểm thử safe_type trên <input> và contenteditable (tiếng Việt + Emoji + Spintax)
            typed_input = await fb_page.safe_type(
                [LocatorSpec(css="#plain-input")],
                "Xin chào {Việt Nam|BinCare} 🇻🇳",
                apply_spintax=True,
            )
            assert typed_input, "safe_type trên <input> phải thành công"
            val_input = await page.locator("#plain-input").input_value()
            assert "Xin chào" in val_input and "🇻🇳" in val_input, f"Giá trị input sai: {val_input!r}"

            typed_ce = await fb_page.safe_type(
                [LocatorSpec(css='div[role="textbox"][contenteditable="true"]')],
                "Bình luận {tuyệt vời|rất hay} 👍",
                scope='[role="article"]',
                apply_spintax=True,
            )
            assert typed_ce, "safe_type trên contenteditable phải thành công"
            val_ce = await page.locator('div[role="textbox"][contenteditable="true"]').inner_text()
            assert "Bình luận" in val_ce and "👍" in val_ce, f"Giá trị contenteditable sai: {val_ce!r}"
            print(f"[PASS] safe_type input & contenteditable: {val_ce!r}")

            # 4. Kiểm thử save_debug_snapshot
            snap_path = await fb_page.save_debug_snapshot("unit_test_snap")
            assert snap_path is not None and snap_path.exists(), "Thư mục debug snapshot không được tạo"
            assert (snap_path / "screenshot.png").exists(), "Thiếu screenshot.png"
            assert (snap_path / "snapshot.json").exists(), "Thiếu snapshot.json"
            snap_meta = json.loads((snap_path / "snapshot.json").read_text(encoding="utf-8"))
            assert snap_meta["uid"] == account.uid and snap_meta["reason"] == "unit_test_snap"
            print(f"[PASS] save_debug_snapshot tạo đủ screenshot.png & snapshot.json")

            # 5. Kiểm thử StopRequestedError khi stop_event được bật
            stop_event.set()
            try:
                fb_page.ensure_alive()
                raise AssertionError("Phải ném StopRequestedError khi stop_event được bật")
            except StopRequestedError:
                print("[PASS] StopRequestedError được ném sạch khi stop_event.set()")
            stop_event.clear()

            # 6. Kiểm thử BrowserClosedError khi đóng page đột ngột
            await page.close()
            try:
                await fb_page.find_visible([LocatorSpec(css="#plain-input")], timeout_sec=1.0)
                raise AssertionError("Phải ném BrowserClosedError khi page đã đóng")
            except BrowserClosedError:
                print("[PASS] BrowserClosedError được ném sạch khi đóng tab/trình duyệt")

    finally:
        server.shutdown()
        shutil.rmtree(tmp_root, ignore_errors=True)


def main() -> None:
    test_spintax()
    asyncio.run(test_safe_fb_page_runtime())
    print("\n=== TẤT CẢ BÀI TEST SAFE_FB_PAGE ĐỀU PASS ===")


if __name__ == "__main__":
    main()
