"""Các tiện ích cốt lõi cho tài khoản Facebook: Cookie Injector, 2FA TOTP (pyotp), Session/Checkpoint Detector và Human-like Actions."""

from __future__ import annotations

import asyncio
import logging
import random
import re
from typing import Any

import pyotp
from playwright.async_api import BrowserContext, Page

from .base import AccountSessionStatus

logger = logging.getLogger("bincare.fb_helpers")

_SKIP_COOKIE_ATTRS = frozenset(
    {
        "expires",
        "max-age",
        "path",
        "domain",
        "secure",
        "httponly",
        "samesite",
        "priority",
        "partitioned",
    }
)


def parse_cookie_string(raw_cookie: str, domain: str = ".facebook.com", path: str = "/") -> list[dict[str, Any]]:
    """
    Parse chuỗi cookie thô dạng `c_user=...;xs=...;datr=...;fr=...;`
    sang danh sách dict chuẩn để truyền vào `context.add_cookies(...)`.
    """
    cookies: list[dict[str, Any]] = []
    if not raw_cookie or not raw_cookie.strip():
        return cookies

    for match in re.finditer(r"([^=;\s]+)=([^;]*)", raw_cookie):
        name = match.group(1).strip()
        value = match.group(2).strip().strip('"')
        if not name or name.lower() in _SKIP_COOKIE_ATTRS:
            continue
        cookies.append(
            {
                "name": name,
                "value": value,
                "domain": domain,
                "path": path,
                "httpOnly": False,
                "secure": True,
                "sameSite": "None",
            }
        )
    return cookies


async def inject_cookies(
    context: BrowserContext,
    raw_cookie: str | None = None,
    cookies: list[dict[str, Any]] | None = None,
) -> int:
    """Nạp cookie từ chuỗi thô hoặc danh sách dict vào BrowserContext. Trả về số cookie đã nạp."""
    to_add: list[dict[str, Any]] = []
    if cookies:
        for c in cookies:
            if c.get("name") and c.get("value") is not None:
                to_add.append(
                    {
                        "name": str(c["name"]),
                        "value": str(c["value"]),
                        "domain": str(c.get("domain") or ".facebook.com"),
                        "path": str(c.get("path") or "/"),
                        "httpOnly": bool(c.get("httpOnly", False)),
                        "secure": bool(c.get("secure", True)),
                        "sameSite": c.get("sameSite") if c.get("sameSite") in ("Strict", "Lax", "None") else "None",
                    }
                )
    elif raw_cookie:
        to_add = parse_cookie_string(raw_cookie)

    if not to_add:
        return 0

    await context.add_cookies(to_add)
    return len(to_add)


def generate_totp(secret: str) -> str:
    """Sinh mã TOTP 6 chữ số từ chuỗi 2FA secret (tự xóa khoảng trắng & viết hoa)."""
    clean = re.sub(r"\s+", "", secret or "").upper()
    if not clean:
        raise ValueError("Chuỗi 2FA secret không được để trống")
    return pyotp.TOTP(clean).now()


async def detect_session_status(page: Page) -> AccountSessionStatus:
    """
    Phân loại trạng thái phiên Facebook dựa trên URL và DOM:
    - LIVE: đã vào trang chủ / Newsfeed.
    - CHECKPOINT_956: URL/DOM chứa checkpoint 956 (khóa két sắt / tài khoản đã bị khóa).
    - CHECKPOINT_282: URL/DOM chứa checkpoint 282 (xác minh danh tính / kháng nghị).
    - LOGGED_OUT: bị đẩy về trang đăng nhập.
    """
    url = (page.url or "").lower()

    if "checkpoint" in url:
        body = (await page.locator("body").inner_text(timeout=5000)).lower() if await page.locator("body").count() else ""
        if "956" in url or "956" in body or "account has been locked" in body or "tài khoản của bạn đã bị khóa" in body:
            return AccountSessionStatus.CHECKPOINT_956
        if "282" in url or "282" in body or "confirm your identity" in body or "xác minh danh tính" in body or "appeal" in body or "kháng nghị" in body:
            return AccountSessionStatus.CHECKPOINT_282
        return AccountSessionStatus.CHECKPOINT_282

    if "/login" in url or "login.php" in url:
        return AccountSessionStatus.LOGGED_OUT

    # Kiểm tra form đăng nhập trên trang chủ
    has_login_form = await page.locator('input[name="email"], input[name="pass"]').count()
    if has_login_form >= 2:
        return AccountSessionStatus.LOGGED_OUT

    # Kiểm tra cookie phiên và vùng nội dung chính [role="main"] / [role="feed"]
    cookies = await page.context.cookies()
    has_c_user = any(c.get("name") == "c_user" and c.get("value") for c in cookies)
    has_xs = any(c.get("name") == "xs" and c.get("value") for c in cookies)
    has_main = (await page.locator('[role="main"], [role="feed"], [role="navigation"]').count()) > 0
    if has_c_user and has_xs and has_main:
        return AccountSessionStatus.LIVE

    return AccountSessionStatus.UNKNOWN


async def human_pause(min_sec: float = 1.2, max_sec: float = 3.5, rng: random.Random | None = None) -> None:
    r = rng or random
    await asyncio.sleep(r.uniform(min_sec, max_sec))


async def scroll_newsfeed(page: Page, scrolls: int = 3, seed: int | None = None) -> int:
    """Lướt Newsfeed với khoảng cuộn và thời gian nghỉ ngẫu nhiên ổn định theo seed."""
    rng = random.Random(seed) if seed is not None else random.Random()
    done = 0
    for _ in range(max(0, scrolls)):
        delta_y = rng.randint(320, 680)
        await page.mouse.wheel(0, delta_y)
        done += 1
        await human_pause(1.8, 4.2, rng=rng)
    return done
