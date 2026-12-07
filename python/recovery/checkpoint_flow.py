"""
Luồng State-Machine hỗ trợ khôi phục Checkpoint 956 & 282 qua SafeFBPage (`fb-checkpoint-recovery`):
- Checkpoint 956: Bắt đầu/Tìm hiểu thêm -> Chọn nhận mã qua Email -> đọc OTP từ BaseMailOtpClient
  -> nhập OTP -> đổi mật khẩu mới (nếu được yêu cầu) -> lưu cookie + mật khẩu mới khi LIVE.
- Checkpoint 282: Nhấn Phản đối/Tiếp tục -> nếu gặp CAPTCHA dừng sạch NEED_CAPTCHA (hoặc chờ người dùng
  tự xác nhận ở chế độ MANUAL_WAIT khi headless=False; tuyệt đối không tự vượt CAPTCHA) -> hỗ trợ chọn ảnh
  chân dung từ thư mục người dùng cung cấp khi có ô tải ảnh xác minh.
"""

from __future__ import annotations

import logging
import re
import secrets
import string
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from browser_engine.base import (
    AccountConfig,
    AccountSessionStatus,
    BrowserClosedError,
    StopRequestedError,
)
from browser_engine.login_flow import _wait_for_manual_captcha, extract_fb_cookies
from browser_engine.safe_page import LocatorSpec, SafeFBPage
from .mail_otp import BaseMailOtpClient

logger = logging.getLogger("bincare.checkpoint")

_START_CP956_SPECS = [
    LocatorSpec(role="button", name=re.compile(r"bắt đầu|tìm hiểu thêm|get started|learn more", re.I)),
    LocatorSpec(role="link", name=re.compile(r"bắt đầu|tìm hiểu thêm|get started|learn more", re.I)),
]

_EMAIL_OPTION_SPECS = [
    LocatorSpec(role="radio", name=re.compile(r"nhận mã qua email|get a code by email|email", re.I)),
    LocatorSpec(role="button", name=re.compile(r"nhận mã qua email|get a code by email", re.I)),
    LocatorSpec(label=re.compile(r"nhận mã qua email|get a code by email|email", re.I)),
]

_OTP_INPUT_SPECS = [
    LocatorSpec(css='input[name="code"], input[name="captcha_response"], input[autocomplete="one-time-code"]'),
    LocatorSpec(placeholder=re.compile(r"nhập mã|enter code|mã xác nhận|6 chữ số|8 chữ số", re.I)),
    LocatorSpec(css='input[type="text"], input[type="tel"], input[inputmode="numeric"]'),
]

_NEW_PASS_INPUT_SPECS = [
    LocatorSpec(css='input[name="password_new"], input[name="new_password"], input[type="password"]'),
    LocatorSpec(placeholder=re.compile(r"mật khẩu mới|new password", re.I)),
]

_SUBMIT_SPECS = [
    LocatorSpec(role="button", name=re.compile(r"^(tiếp tục|tiếp|gửi|xác nhận|lưu thay đổi|continue|next|submit|confirm|save changes)$", re.I)),
    LocatorSpec(css='button[type="submit"], input[type="submit"]'),
]

_APPEAL_282_SPECS = [
    LocatorSpec(role="button", name=re.compile(r"phản đối quyết định|yêu cầu xem xét|appeal|disagree with decision|tiếp tục|continue", re.I)),
    LocatorSpec(role="link", name=re.compile(r"phản đối quyết định|yêu cầu xem xét|appeal|disagree with decision", re.I)),
]

_IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp"}


@dataclass
class CheckpointRecoveryResult:
    ok: bool
    uid: str
    status: AccountSessionStatus
    url: str = ""
    new_password: str | None = None
    cookies: list[dict[str, Any]] = field(default_factory=list)
    message: str = ""
    error: str | None = None
    debug_dir: str | None = None


def generate_strong_password(length: int = 16) -> str:
    """Sinh mật khẩu ngẫu nhiên mạnh đạt yêu cầu bảo mật khi đổi mật khẩu Checkpoint 956."""
    length = max(12, length)
    alphabet = string.ascii_letters + string.digits + "@#!$%&*"
    chars = [
        secrets.choice(string.ascii_uppercase),
        secrets.choice(string.ascii_lowercase),
        secrets.choice(string.digits),
        secrets.choice("@#!$%&*"),
    ] + [secrets.choice(alphabet) for _ in range(length - 4)]
    secrets.SystemRandom().shuffle(chars)
    return "".join(chars)


def _pick_portrait_image(portrait_dir: Path | None) -> Path | None:
    if not portrait_dir or not portrait_dir.exists() or not portrait_dir.is_dir():
        return None
    candidates = sorted(p for p in portrait_dir.iterdir() if p.is_file() and p.suffix.lower() in _IMAGE_EXTS)
    return candidates[0] if candidates else None


async def _has_captcha_challenge(fb_page: SafeFBPage) -> bool:
    """Phát hiện khung CAPTCHA xuất hiện ngay bên trong trang Checkpoint 956/282."""
    fb_page.ensure_alive()
    try:
        has_frame = (
            await fb_page.page.locator(
                'iframe[src*="captcha" i], iframe[title*="captcha" i], iframe[src*="arkose" i], #captcha'
            ).count()
        ) > 0
        if has_frame:
            return True
        body = (await fb_page.page.locator("body").inner_text(timeout=1500)).lower()
        return any(
            k in body
            for k in (
                "nhập các ký tự bạn thấy",
                "enter the characters you see",
                "i'm not a robot",
                "tôi không phải người máy",
            )
        )
    except Exception:
        return False


async def recover_checkpoint_956(
    fb_page: SafeFBPage,
    account: AccountConfig,
    mail_client: BaseMailOtpClient | None = None,
    new_password: str | None = None,
    max_steps: int = 10,
    timeout_sec: float = 120.0,
    include_all_cookies: bool = False,
) -> CheckpointRecoveryResult:
    """Chạy State-Machine hỗ trợ gỡ Checkpoint 956 qua Email OTP."""
    uid = account.uid
    deadline = time.monotonic() + max(20.0, timeout_sec)
    chosen_password: str | None = None
    otp_submitted = False

    try:
        for step in range(1, max_steps + 1):
            fb_page.ensure_alive()
            if time.monotonic() >= deadline:
                snap = await fb_page.save_debug_snapshot("cp956_timeout")
                return CheckpointRecoveryResult(
                    ok=False,
                    uid=uid,
                    status=AccountSessionStatus.CHECKPOINT_956,
                    url=fb_page.page.url,
                    error=f"Hết thời gian xử lý Checkpoint 956 ({timeout_sec:.0f}s)",
                    debug_dir=str(snap) if snap else None,
                )

            state = await fb_page.global_guard()
            logger.info("[%s] [CP956] Step %d/%d -> %s (%s)", uid, step, max_steps, state.value, fb_page.page.url)

            if state == AccountSessionStatus.LIVE:
                cookies = await extract_fb_cookies(fb_page.page.context, include_all=include_all_cookies)
                return CheckpointRecoveryResult(
                    ok=True,
                    uid=uid,
                    status=AccountSessionStatus.LIVE,
                    url=fb_page.page.url,
                    new_password=chosen_password,
                    cookies=cookies,
                    message=f"Đã khôi phục Checkpoint 956 thành công cho UID {uid}",
                )

            if state == AccountSessionStatus.PRE_AUTH_CAPTCHA or await _has_captcha_challenge(fb_page):
                snap = await fb_page.save_debug_snapshot("cp956_need_captcha")
                return CheckpointRecoveryResult(
                    ok=False,
                    uid=uid,
                    status=AccountSessionStatus.NEED_CAPTCHA,
                    url=fb_page.page.url,
                    error="Checkpoint 956 yêu cầu xác minh CAPTCHA (NEED_CAPTCHA)",
                    debug_dir=str(snap) if snap else None,
                )

            # Bước A: Ô nhập mật khẩu mới
            if await fb_page.find_visible(_NEW_PASS_INPUT_SPECS, timeout_sec=0.8) is not None:
                pwd = new_password or generate_strong_password()
                typed = await fb_page.safe_type(_NEW_PASS_INPUT_SPECS, pwd, apply_spintax=False, debug_label="cp956_new_pass")
                if typed:
                    chosen_password = pwd
                    await fb_page.safe_click(_SUBMIT_SPECS, timeout_sec=4.0, debug_label="cp956_save_pass")
                    await fb_page.safe_sleep(1.5)
                    continue

            # Bước B: Ô nhập mã OTP từ Email
            if await fb_page.find_visible(_OTP_INPUT_SPECS, timeout_sec=0.8) is not None:
                if mail_client is None:
                    return CheckpointRecoveryResult(
                        ok=False,
                        uid=uid,
                        status=AccountSessionStatus.CHECKPOINT_956,
                        url=fb_page.page.url,
                        error="Cần BaseMailOtpClient để đọc mã OTP Email cho Checkpoint 956",
                    )
                if otp_submitted:
                    snap = await fb_page.save_debug_snapshot("cp956_otp_rejected")
                    return CheckpointRecoveryResult(
                        ok=False,
                        uid=uid,
                        status=AccountSessionStatus.CHECKPOINT_956,
                        url=fb_page.page.url,
                        error="Mã OTP đã nhập nhưng trang không chuyển bước tiếp theo",
                        debug_dir=str(snap) if snap else None,
                    )
                otp_code = await mail_client.fetch_fb_otp(
                    timeout_sec=min(45.0, max(5.0, deadline - time.monotonic())),
                    stop_event=fb_page.stop_event,
                )
                if not otp_code:
                    snap = await fb_page.save_debug_snapshot("cp956_no_otp")
                    return CheckpointRecoveryResult(
                        ok=False,
                        uid=uid,
                        status=AccountSessionStatus.CHECKPOINT_956,
                        url=fb_page.page.url,
                        error="Không nhận được mã OTP Facebook trong hộp thư",
                        debug_dir=str(snap) if snap else None,
                    )
                await fb_page.safe_type(_OTP_INPUT_SPECS, otp_code, apply_spintax=False, debug_label="cp956_otp")
                otp_submitted = True
                await fb_page.safe_click(_SUBMIT_SPECS, timeout_sec=4.0, debug_label="cp956_otp_submit")
                await fb_page.safe_sleep(1.5)
                continue

            # Bước C: Chọn phương thức nhận mã qua Email
            if await fb_page.safe_click(_EMAIL_OPTION_SPECS, timeout_sec=1.2):
                await fb_page.safe_sleep(0.5)
                await fb_page.safe_click(_SUBMIT_SPECS, timeout_sec=3.0)
                await fb_page.safe_sleep(1.2)
                continue

            # Bước D: Nút Bắt đầu / Tìm hiểu thêm hoặc Tiếp tục
            if await fb_page.safe_click(_START_CP956_SPECS, timeout_sec=1.2):
                await fb_page.safe_sleep(1.2)
                continue
            if await fb_page.safe_click(_SUBMIT_SPECS, timeout_sec=1.2):
                await fb_page.safe_sleep(1.2)
                continue

            await fb_page.safe_sleep(1.5)

        snap = await fb_page.save_debug_snapshot("cp956_max_steps")
        return CheckpointRecoveryResult(
            ok=False,
            uid=uid,
            status=AccountSessionStatus.CHECKPOINT_956,
            url=fb_page.page.url,
            error=f"Vượt quá số bước xử lý Checkpoint 956 ({max_steps})",
            debug_dir=str(snap) if snap else None,
        )
    except (BrowserClosedError, StopRequestedError) as err:
        return CheckpointRecoveryResult(ok=False, uid=uid, status=AccountSessionStatus.UNKNOWN, error=str(err))


async def recover_checkpoint_282(
    fb_page: SafeFBPage,
    account: AccountConfig,
    portrait_dir: Path | None = None,
    manual_captcha: bool = False,
    manual_captcha_timeout_sec: float = 120.0,
    headless: bool = False,
    max_steps: int = 8,
    timeout_sec: float = 120.0,
    include_all_cookies: bool = False,
) -> CheckpointRecoveryResult:
    """Chạy State-Machine hỗ trợ Checkpoint 282 (MANUAL_WAIT cho CAPTCHA + chọn ảnh chân dung nếu cấu hình)."""
    uid = account.uid
    deadline = time.monotonic() + max(20.0, timeout_sec)
    photo_uploaded = False

    try:
        for step in range(1, max_steps + 1):
            fb_page.ensure_alive()
            if time.monotonic() >= deadline:
                snap = await fb_page.save_debug_snapshot("cp282_timeout")
                return CheckpointRecoveryResult(
                    ok=False,
                    uid=uid,
                    status=AccountSessionStatus.CHECKPOINT_282,
                    url=fb_page.page.url,
                    error=f"Hết thời gian xử lý Checkpoint 282 ({timeout_sec:.0f}s)",
                    debug_dir=str(snap) if snap else None,
                )

            state = await fb_page.global_guard()
            logger.info("[%s] [CP282] Step %d/%d -> %s (%s)", uid, step, max_steps, state.value, fb_page.page.url)

            if state == AccountSessionStatus.LIVE:
                cookies = await extract_fb_cookies(fb_page.page.context, include_all=include_all_cookies)
                return CheckpointRecoveryResult(
                    ok=True,
                    uid=uid,
                    status=AccountSessionStatus.LIVE,
                    url=fb_page.page.url,
                    cookies=cookies,
                    message=f"Checkpoint 282 đã đạt trạng thái LIVE cho UID {uid}",
                )

            if state == AccountSessionStatus.PRE_AUTH_CAPTCHA or await _has_captcha_challenge(fb_page):
                if manual_captcha and not headless:
                    after = await _wait_for_manual_captcha(fb_page, manual_captcha_timeout_sec)
                    if after != AccountSessionStatus.PRE_AUTH_CAPTCHA:
                        continue
                snap = await fb_page.save_debug_snapshot("cp282_need_captcha")
                return CheckpointRecoveryResult(
                    ok=False,
                    uid=uid,
                    status=AccountSessionStatus.NEED_CAPTCHA,
                    url=fb_page.page.url,
                    error="Checkpoint 282 yêu cầu người dùng xác minh CAPTCHA (NEED_CAPTCHA)",
                    debug_dir=str(snap) if snap else None,
                )

            # Kiểm tra ô tải ảnh chân dung nếu có
            file_inputs = fb_page.page.locator('input[type="file"]')
            if not photo_uploaded and await file_inputs.count() > 0:
                img_path = _pick_portrait_image(portrait_dir)
                if img_path is None:
                    snap = await fb_page.save_debug_snapshot("cp282_missing_portrait")
                    return CheckpointRecoveryResult(
                        ok=False,
                        uid=uid,
                        status=AccountSessionStatus.CHECKPOINT_282,
                        url=fb_page.page.url,
                        error="Trang Checkpoint 282 yêu cầu ảnh chân dung nhưng chưa cấu hình thư mục ảnh hợp lệ",
                        debug_dir=str(snap) if snap else None,
                    )
                await file_inputs.first.set_input_files(str(img_path))
                photo_uploaded = True
                logger.info("[%s] [CP282] Đã tải ảnh xác minh: %s", uid, img_path.name)
                await fb_page.safe_sleep(1.0)
                await fb_page.safe_click(_SUBMIT_SPECS, timeout_sec=4.0)
                await fb_page.safe_sleep(1.5)
                continue

            if await fb_page.safe_click(_APPEAL_282_SPECS, timeout_sec=1.5):
                await fb_page.safe_sleep(1.5)
                continue

            if await fb_page.safe_click(_SUBMIT_SPECS, timeout_sec=1.2):
                await fb_page.safe_sleep(1.5)
                continue

            await fb_page.safe_sleep(1.5)

        snap = await fb_page.save_debug_snapshot("cp282_max_steps")
        return CheckpointRecoveryResult(
            ok=False,
            uid=uid,
            status=AccountSessionStatus.CHECKPOINT_282,
            url=fb_page.page.url,
            error=f"Vượt quá số bước xử lý Checkpoint 282 ({max_steps})",
            debug_dir=str(snap) if snap else None,
        )
    except (BrowserClosedError, StopRequestedError) as err:
        return CheckpointRecoveryResult(ok=False, uid=uid, status=AccountSessionStatus.UNKNOWN, error=str(err))
