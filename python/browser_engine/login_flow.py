"""
State-Machine đăng nhập Facebook chuẩn hóa qua SafeFBPage:
- Ưu tiên phiên/cookie hiện có; nếu cookie chết -> context.clear_cookies() sạch trước khi login lại
- Vòng lặp giới hạn bước (max_steps) + deadline (timeout_sec), không vòng lặp vô hạn
- Xử lý rõ từng trạng thái: LOGGED_OUT, PRE_AUTH_CAPTCHA (dừng sạch NEED_CAPTCHA hoặc chờ người dùng tự giải),
  TWO_FACTOR_APP_APPROVAL, TWO_FACTOR_CODE_INPUT (pyotp), TRUST_DEVICE, CHECKPOINT_956/282, ACTION_BLOCKED, LIVE
"""

from __future__ import annotations

import logging
import re
import time
from typing import Any

from playwright.async_api import BrowserContext

from .base import (
    AccountConfig,
    AccountSessionStatus,
    BrowserClosedError,
    SessionResult,
    StopRequestedError,
)
from .fb_helpers import generate_totp, inject_cookies
from .safe_page import LocatorSpec, SafeFBPage

logger = logging.getLogger("bincare.login_flow")

_EMAIL_INPUT_SPECS = [
    LocatorSpec(css='input[name="email"]'),
    LocatorSpec(css="#email"),
    LocatorSpec(label=re.compile(r"email|số điện thoại|mobile number|phone", re.I)),
    LocatorSpec(placeholder=re.compile(r"email|số điện thoại|mobile number|phone", re.I)),
    LocatorSpec(css='input[type="email"], input[autocomplete="username"], form input[type="text"]'),
]

_PASS_INPUT_SPECS = [
    LocatorSpec(css='input[name="pass"]'),
    LocatorSpec(css="#pass"),
    LocatorSpec(css='input[type="password"]'),
    LocatorSpec(label=re.compile(r"mật khẩu|password", re.I)),
    LocatorSpec(placeholder=re.compile(r"mật khẩu|password", re.I)),
]

_LOGIN_BTN_SPECS = [
    LocatorSpec(css='button[name="login"]'),
    LocatorSpec(role="button", name=re.compile(r"^(đăng nhập|log in)$", re.I)),
    LocatorSpec(css='button[type="submit"], input[type="submit"]'),
]

_TRY_ANOTHER_WAY_SPECS = [
    LocatorSpec(role="button", name=re.compile(r"thử cách khác|try another way", re.I)),
    LocatorSpec(role="link", name=re.compile(r"thử cách khác|try another way", re.I)),
    LocatorSpec(text=re.compile(r"thử cách khác|try another way", re.I)),
]

_AUTH_APP_OPTION_SPECS = [
    LocatorSpec(role="radio", name=re.compile(r"ứng dụng xác thực|authentication app", re.I)),
    LocatorSpec(label=re.compile(r"ứng dụng xác thực|authentication app", re.I)),
    LocatorSpec(text=re.compile(r"ứng dụng xác thực|authentication app", re.I)),
]

_CONTINUE_BTN_SPECS = [
    LocatorSpec(role="button", name=re.compile(r"^(tiếp tục|continue|gửi|submit|xác nhận|confirm)$", re.I)),
    LocatorSpec(css='button[type="submit"], input[type="submit"]'),
]

_TWO_FA_INPUT_SPECS = [
    LocatorSpec(css='#approvals_code, input[name="approvals_code"]'),
    LocatorSpec(css='input[autocomplete="one-time-code"]'),
    LocatorSpec(css='input[inputmode="numeric"], input[maxlength="6"], input[maxlength="8"]'),
    LocatorSpec(role="textbox", name=re.compile(r"mã|code|6|digit|số", re.I)),
    LocatorSpec(placeholder=re.compile(r"mã|code|6 chữ số|6-digit", re.I)),
    LocatorSpec(css='form input[type="text"], input[type="tel"], input[type="number"], input[type="text"]'),
]

_TRUST_DEVICE_SPECS = [
    LocatorSpec(
        role="button",
        name=re.compile(r"tin cậy thiết bị|trust this device|lưu trình duyệt|save browser|luôn xác nhận", re.I),
    ),
    LocatorSpec(role="button", name=re.compile(r"^(tiếp tục|continue)$", re.I)),
]


async def extract_fb_cookies(context: BrowserContext, include_all: bool = False) -> list[dict[str, Any]]:
    """Lọc toàn bộ cookie thuộc domain facebook.com / .facebook.com."""
    all_cookies = await context.cookies()
    if include_all:
        return list(all_cookies)
    return [
        c
        for c in all_cookies
        if str(c.get("domain", "")).lower() == "facebook.com"
        or str(c.get("domain", "")).lower().endswith(".facebook.com")
    ]


async def _wait_for_manual_captcha(
    fb_page: SafeFBPage,
    timeout_sec: float,
) -> AccountSessionStatus:
    """Chờ người dùng tự hoàn thành xác minh bảo mật trong cửa sổ hiển thị (không tự vượt CAPTCHA)."""
    deadline = time.monotonic() + max(5.0, timeout_sec)
    logger.warning("[%s] [LOGIN] Đang chờ người dùng tự hoàn thành CAPTCHA (tối đa %.0fs)...", fb_page.uid, timeout_sec)
    while time.monotonic() < deadline:
        await fb_page.safe_sleep(2.5)
        state = await fb_page.detect_health()
        if state != AccountSessionStatus.PRE_AUTH_CAPTCHA:
            return state
    return AccountSessionStatus.PRE_AUTH_CAPTCHA


async def login_state_machine(
    fb_page: SafeFBPage,
    account: AccountConfig,
    max_steps: int = 12,
    timeout_sec: float = 120.0,
    manual_captcha: bool = False,
    manual_captcha_timeout_sec: float = 120.0,
    headless: bool = False,
    base_url: str = "https://www.facebook.com",
) -> SessionResult:
    """
    Chạy State-Machine đăng nhập Facebook cho một tài khoản trên SafeFBPage.
    """
    uid = account.uid
    root_url = base_url.rstrip("/")
    is_mock_host = not root_url.startswith("https://www.facebook.com")
    deadline = time.monotonic() + max(20.0, timeout_sec)
    creds_attempts = 0
    twofa_attempts = 0
    last_totp_code = ""
    unknown_streak = 0
    cookies_cleared = False

    try:
        # Bước 0: Nạp cookie sẵn có (nếu có) và kiểm tra phiên hiện tại
        has_seed_cookies = bool(account.cookies or account.raw_cookie)
        if has_seed_cookies:
            added = await inject_cookies(
                fb_page.page.context,
                raw_cookie=account.raw_cookie,
                cookies=account.cookies,
            )
            logger.info("[%s] [LOGIN] Đã nạp %d cookie khởi tạo", uid, added)

        await fb_page.safe_goto(f"{root_url}/")
        await fb_page.safe_sleep(fb_page.rng.uniform(1.0, 1.8) if is_mock_host else fb_page.rng.uniform(2.0, 3.2))

        for step in range(1, max_steps + 1):
            fb_page.ensure_alive()
            if time.monotonic() >= deadline:
                debug_dir = await fb_page.save_debug_snapshot("login_timeout")
                return SessionResult(
                    ok=False,
                    uid=uid,
                    status=AccountSessionStatus.UNKNOWN,
                    url=fb_page.page.url,
                    error=f"Hết thời gian chờ đăng nhập ({timeout_sec:.0f}s)",
                    debug_dir=str(debug_dir) if debug_dir else None,
                )

            state = await fb_page.global_guard()
            logger.info("[%s] [LOGIN] Step %d/%d -> %s (%s)", uid, step, max_steps, state.value, fb_page.page.url)

            if state != AccountSessionStatus.UNKNOWN:
                unknown_streak = 0

            # 1. Đã đăng nhập thành công -> Lưu cookie mới nhất
            if state == AccountSessionStatus.LIVE:
                fb_cookies = await extract_fb_cookies(fb_page.page.context, include_all=is_mock_host)
                return SessionResult(
                    ok=True,
                    uid=uid,
                    status=AccountSessionStatus.LIVE,
                    url=fb_page.page.url,
                    cookies=fb_cookies,
                    message=f"Đăng nhập thành công cho UID {uid} ({len(fb_cookies)} cookies)",
                )

            # 2. Checkpoint / Khóa tạm -> Dừng ngay lập tức
            if state in (
                AccountSessionStatus.CHECKPOINT_956,
                AccountSessionStatus.CHECKPOINT_282,
                AccountSessionStatus.ACTION_BLOCKED,
            ):
                debug_dir = await fb_page.save_debug_snapshot(f"login_{state.value.lower()}")
                return SessionResult(
                    ok=False,
                    uid=uid,
                    status=state,
                    url=fb_page.page.url,
                    error=f"Tài khoản gặp trạng thái {state.value}",
                    debug_dir=str(debug_dir) if debug_dir else None,
                )

            # 3. CAPTCHA trước đăng nhập -> Không vượt tự động; dừng NEED_CAPTCHA hoặc chờ người dùng giải tay
            if state == AccountSessionStatus.PRE_AUTH_CAPTCHA:
                if manual_captcha and not headless:
                    after_wait = await _wait_for_manual_captcha(fb_page, manual_captcha_timeout_sec)
                    if after_wait != AccountSessionStatus.PRE_AUTH_CAPTCHA:
                        continue
                debug_dir = await fb_page.save_debug_snapshot("login_need_captcha")
                return SessionResult(
                    ok=False,
                    uid=uid,
                    status=AccountSessionStatus.NEED_CAPTCHA,
                    url=fb_page.page.url,
                    error="Yêu cầu xác minh CAPTCHA trước đăng nhập (NEED_CAPTCHA)",
                    debug_dir=str(debug_dir) if debug_dir else None,
                )

            # 4. Chưa đăng nhập -> Xóa cookie chết (1 lần) và nhập tài khoản/mật khẩu
            if state == AccountSessionStatus.LOGGED_OUT:
                if has_seed_cookies and not cookies_cleared:
                    logger.info("[%s] [LOGIN] Cookie cũ đã hết hạn -> xóa sạch cookie trình duyệt", uid)
                    await fb_page.page.context.clear_cookies()
                    cookies_cleared = True
                    await fb_page.safe_goto(f"{root_url}/login/")
                    await fb_page.safe_sleep(fb_page.rng.uniform(0.6, 1.0) if is_mock_host else fb_page.rng.uniform(1.5, 2.5))
                    continue

                login_id = (account.email or account.uid or "").strip()
                password = (account.fb_password or "").strip()
                if not login_id or not password:
                    return SessionResult(
                        ok=False,
                        uid=uid,
                        status=AccountSessionStatus.LOGGED_OUT,
                        url=fb_page.page.url,
                        error="Cookie đã hết hạn và không có đủ thông tin UID/Email + Mật khẩu để đăng nhập lại",
                    )

                creds_attempts += 1
                if creds_attempts > 2:
                    debug_dir = await fb_page.save_debug_snapshot("login_creds_rejected")
                    return SessionResult(
                        ok=False,
                        uid=uid,
                        status=AccountSessionStatus.LOGGED_OUT,
                        url=fb_page.page.url,
                        error="Đăng nhập bằng mật khẩu không thành công sau 2 lần thử",
                        debug_dir=str(debug_dir) if debug_dir else None,
                    )

                ok_email = await fb_page.safe_type(
                    _EMAIL_INPUT_SPECS,
                    login_id,
                    apply_spintax=False,
                    debug_label="login_email",
                )
                await fb_page.safe_sleep(fb_page.rng.uniform(0.4, 0.9))
                ok_pass = await fb_page.safe_type(
                    _PASS_INPUT_SPECS,
                    password,
                    apply_spintax=False,
                    debug_label="login_pass",
                )
                if not (ok_email and ok_pass):
                    debug_dir = await fb_page.save_debug_snapshot("login_form_missing")
                    return SessionResult(
                        ok=False,
                        uid=uid,
                        status=AccountSessionStatus.LOGGED_OUT,
                        url=fb_page.page.url,
                        error="Không tìm thấy ô nhập tài khoản hoặc mật khẩu",
                        debug_dir=str(debug_dir) if debug_dir else None,
                    )

                await fb_page.safe_sleep(fb_page.rng.uniform(0.5, 1.1))
                clicked = await fb_page.safe_click(_LOGIN_BTN_SPECS, debug_label="login_submit")
                if not clicked:
                    await fb_page.page.keyboard.press("Enter")
                await fb_page.safe_sleep(fb_page.rng.uniform(3.0, 4.5))
                continue

            # 5. Chờ phê duyệt trên thiết bị khác -> Chuyển sang Ứng dụng xác thực (TOTP)
            if state == AccountSessionStatus.TWO_FACTOR_APP_APPROVAL:
                if await fb_page.safe_click(_TRY_ANOTHER_WAY_SPECS, timeout_sec=5.0):
                    await fb_page.safe_sleep(fb_page.rng.uniform(1.2, 2.0))
                if await fb_page.safe_click(_AUTH_APP_OPTION_SPECS, timeout_sec=5.0):
                    await fb_page.safe_sleep(fb_page.rng.uniform(0.6, 1.2))
                await fb_page.safe_click(_CONTINUE_BTN_SPECS, timeout_sec=5.0)
                await fb_page.safe_sleep(fb_page.rng.uniform(2.0, 3.2))
                continue

            # 6. Ô nhập mã 2FA (TOTP 6 số)
            if state == AccountSessionStatus.TWO_FACTOR_CODE_INPUT:
                if not account.two_fa_secret:
                    return SessionResult(
                        ok=False,
                        uid=uid,
                        status=AccountSessionStatus.TWO_FACTOR_CODE_INPUT,
                        url=fb_page.page.url,
                        error="Tài khoản yêu cầu 2FA nhưng chưa cấu hình mã bí mật 2FA (two_fa_secret)",
                    )

                twofa_attempts += 1
                if twofa_attempts > 2:
                    debug_dir = await fb_page.save_debug_snapshot("login_2fa_failed")
                    return SessionResult(
                        ok=False,
                        uid=uid,
                        status=AccountSessionStatus.TWO_FACTOR_CODE_INPUT,
                        url=fb_page.page.url,
                        error="Xác thực 2FA thất bại sau 2 lần thử",
                        debug_dir=str(debug_dir) if debug_dir else None,
                    )

                # Tránh gửi mã sắp hết hạn (< 4s) hoặc trùng mã vừa gửi
                remaining = 30 - (int(time.time()) % 30)
                code = generate_totp(account.two_fa_secret)
                if remaining <= 4 or code == last_totp_code:
                    wait_sec = remaining + 1.5
                    logger.info("[%s] Đợi %.1fs để sinh mã 2FA chu kỳ mới", uid, wait_sec)
                    await fb_page.safe_sleep(wait_sec)
                    code = generate_totp(account.two_fa_secret)

                last_totp_code = code
                logger.info("[%s] [LOGIN] Đang nhập mã 2FA (TOTP) cho tài khoản...", uid)
                typed = await fb_page.safe_type(
                    _TWO_FA_INPUT_SPECS,
                    code,
                    apply_spintax=False,
                    debug_label="twofa_input",
                )
                if not typed:
                    debug_dir = await fb_page.save_debug_snapshot("login_2fa_input_missing")
                    return SessionResult(
                        ok=False,
                        uid=uid,
                        status=AccountSessionStatus.TWO_FACTOR_CODE_INPUT,
                        url=fb_page.page.url,
                        error="Không tìm thấy ô nhập mã 2FA",
                        debug_dir=str(debug_dir) if debug_dir else None,
                    )

                await fb_page.safe_sleep(fb_page.rng.uniform(0.4, 0.9))
                if not await fb_page.safe_click(_CONTINUE_BTN_SPECS, timeout_sec=4.0):
                    await fb_page.page.keyboard.press("Enter")
                await fb_page.safe_sleep(fb_page.rng.uniform(3.0, 4.5))
                continue

            # 7. Tin cậy thiết bị / Lưu trình duyệt
            if state == AccountSessionStatus.TRUST_DEVICE:
                await fb_page.safe_click(_TRUST_DEVICE_SPECS, timeout_sec=5.0, debug_label="trust_device")
                await fb_page.safe_sleep(fb_page.rng.uniform(2.5, 4.0))
                continue

            # 8. Trạng thái UNKNOWN -> Đợi ngắn 1 lần, nếu lặp lại thì chụp debug và dừng
            unknown_streak += 1
            if unknown_streak >= 2:
                debug_dir = await fb_page.save_debug_snapshot("login_unknown_state")
                return SessionResult(
                    ok=False,
                    uid=uid,
                    status=AccountSessionStatus.UNKNOWN,
                    url=fb_page.page.url,
                    error="Không nhận diện được trạng thái trang đăng nhập (UNKNOWN)",
                    debug_dir=str(debug_dir) if debug_dir else None,
                )
            await fb_page.safe_sleep(2.5)

        debug_dir = await fb_page.save_debug_snapshot("login_max_steps")
        return SessionResult(
            ok=False,
            uid=uid,
            status=AccountSessionStatus.UNKNOWN,
            url=fb_page.page.url,
            error=f"Vượt quá số bước đăng nhập tối đa ({max_steps})",
            debug_dir=str(debug_dir) if debug_dir else None,
        )

    except BrowserClosedError as err:
        logger.warning("[%s] %s", uid, err)
        return SessionResult(ok=False, uid=uid, status=AccountSessionStatus.UNKNOWN, error=str(err))
    except StopRequestedError as err:
        logger.warning("[%s] %s", uid, err)
        return SessionResult(ok=False, uid=uid, status=AccountSessionStatus.UNKNOWN, error=str(err))
