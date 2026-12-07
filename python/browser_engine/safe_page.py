"""
SafeFBPage (DOMController) — Lõi tương tác trình duyệt chống gãy DOM cho Facebook:
- Semantic Multi-Strategy Locator (cấm class obfuscated `.x...` và XPath tuyệt đối)
- Thao tác giống người thật: safe_click, safe_type (input + contenteditable + Spintax), safe_hover, human_scroll
- Bảo vệ chống lỗi `Target page, context or browser has been closed` -> ném BrowserClosedError sạch
- Global Guard: tự đóng popup bất ngờ & phát hiện nhanh trạng thái sức khỏe tài khoản
- Debug Snapshot tự động khi lỗi tìm phần tử hoặc trạng thái UNKNOWN
"""

from __future__ import annotations

import asyncio
import json
import logging
import platform
import random
import re
import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Literal, Sequence

from playwright.async_api import Error as PlaywrightError
from playwright.async_api import Locator, Page

from .base import AccountSessionStatus, BrowserClosedError, StopRequestedError

logger = logging.getLogger("bincare.safe_page")

_CLOSED_ERROR_MARKERS = (
    "target page, context or browser has been closed",
    "target closed",
    "browser has been closed",
    "context has been closed",
    "page has been closed",
    "session closed",
)

_SPINTAX_PATTERN = re.compile(r"\{([^{}]+)\}")


def parse_spintax(text: str, rng: random.Random | None = None) -> str:
    """Giải mã Spintax lồng nhau dạng `{Xin chào|Chào bạn|{Hello|Hi}}`."""
    r = rng or random
    out = text
    for _ in range(10):
        match = _SPINTAX_PATTERN.search(out)
        if not match:
            break
        out = _SPINTAX_PATTERN.sub(lambda m: r.choice(m.group(1).split("|")), out)
    return out


@dataclass(frozen=True, slots=True)
class LocatorSpec:
    """Đặc tả tìm phần tử ngữ nghĩa (ưu tiên thuộc tính ổn định & ARIA role song ngữ)."""

    css: str | None = None
    role: Literal["button", "textbox", "link", "dialog", "article", "checkbox", "radio", "menuitem", "tab", "combobox"] | None = None
    name: str | re.Pattern[str] | None = None
    placeholder: str | re.Pattern[str] | None = None
    label: str | re.Pattern[str] | None = None
    text: str | re.Pattern[str] | None = None
    test_id: str | None = None


def _is_closed_error(err: Exception) -> bool:
    msg = str(err).lower()
    return any(marker in msg for marker in _CLOSED_ERROR_MARKERS)


class SafeFBPage:
    """Wrapper an toàn bọc quanh Playwright Page cho mọi thao tác Facebook."""

    def __init__(
        self,
        page: Page,
        uid: str,
        seed: int | None = None,
        stop_event: asyncio.Event | None = None,
        debug_root: Path | None = None,
    ) -> None:
        self.page = page
        self.uid = uid
        self.rng = random.Random(seed) if seed is not None else random.Random()
        self.stop_event = stop_event
        self.debug_root = debug_root or (Path("logs") / "debug")

    # ---------- Bảo vệ vòng đời trang / dừng luồng ----------

    def ensure_alive(self) -> None:
        """Kiểm tra trước MỌI lệnh Playwright — tuyệt đối không để loop spam lỗi khi trang đã đóng."""
        if self.stop_event is not None and self.stop_event.is_set():
            raise StopRequestedError(f"[{self.uid}] Đã nhận lệnh dừng thao tác")
        try:
            if self.page.is_closed():
                raise BrowserClosedError(f"[{self.uid}] Trình duyệt hoặc tab đã bị đóng")
        except BrowserClosedError:
            raise
        except Exception as err:
            raise BrowserClosedError(f"[{self.uid}] Trình duyệt không còn khả dụng: {err}") from err

    def _wrap_error(self, err: Exception) -> None:
        if _is_closed_error(err) or self.page.is_closed():
            raise BrowserClosedError(f"[{self.uid}] Trình duyệt/tab đã bị đóng giữa chừng") from err

    async def safe_sleep(self, seconds: float) -> None:
        deadline = time.monotonic() + max(0.0, seconds)
        while time.monotonic() < deadline:
            self.ensure_alive()
            await asyncio.sleep(min(0.25, max(0.0, deadline - time.monotonic())))

    async def safe_goto(self, url: str, timeout_ms: int = 45_000) -> None:
        self.ensure_alive()
        try:
            await self.page.goto(url, wait_until="domcontentloaded", timeout=timeout_ms)
        except PlaywrightError as err:
            self._wrap_error(err)
            raise

    # ---------- Semantic Multi-Strategy Locator ----------

    def _build_locator(self, root: Page | Locator, spec: LocatorSpec) -> Locator:
        if spec.test_id:
            return root.get_by_test_id(spec.test_id)
        if spec.role:
            return root.get_by_role(spec.role, name=spec.name) if spec.name is not None else root.get_by_role(spec.role)
        if spec.label is not None:
            return root.get_by_label(spec.label)
        if spec.placeholder is not None:
            return root.get_by_placeholder(spec.placeholder)
        if spec.text is not None:
            return root.get_by_text(spec.text)
        if spec.css:
            return root.locator(spec.css)
        raise ValueError("LocatorSpec phải có ít nhất một tiêu chí tìm kiếm")

    async def find_visible(
        self,
        specs: Sequence[LocatorSpec],
        scope: str | Locator | None = None,
        timeout_sec: float = 6.0,
    ) -> Locator | None:
        """Tìm phần tử ĐANG HIỂN THỊ thực sự theo thứ tự ưu tiên chiến lược ngữ nghĩa (có deadline)."""
        deadline = time.monotonic() + max(0.2, timeout_sec)
        while time.monotonic() < deadline:
            self.ensure_alive()
            root: Page | Locator
            if isinstance(scope, str):
                root = self.page.locator(scope).first
            elif scope is not None:
                root = scope
            else:
                root = self.page

            for spec in specs:
                self.ensure_alive()
                try:
                    loc = self._build_locator(root, spec)
                    count = await loc.count()
                    if count <= 0:
                        continue
                    for idx in range(min(count, 8)):
                        self.ensure_alive()
                        cand = loc.nth(idx)
                        if await cand.is_visible():
                            box = await cand.bounding_box()
                            if box and box["width"] > 2 and box["height"] > 2:
                                return cand
                except PlaywrightError as err:
                    self._wrap_error(err)
                    continue
            await self.safe_sleep(0.25)
        return None

    # ---------- Thao tác giống người thật ----------

    async def safe_click(
        self,
        specs: Sequence[LocatorSpec],
        scope: str | Locator | None = None,
        timeout_sec: float = 6.0,
        retries: int = 2,
        debug_label: str | None = None,
    ) -> bool:
        """Tìm phần tử hiển thị, cuộn vào tầm nhìn, hover nhẹ rồi click; tự retry khi DOM re-render."""
        for attempt in range(retries + 1):
            self.ensure_alive()
            target = await self.find_visible(specs, scope=scope, timeout_sec=timeout_sec)
            if target is None:
                if attempt < retries:
                    await self.safe_sleep(0.4)
                    continue
                if debug_label:
                    await self.save_debug_snapshot(f"click_not_found_{debug_label}")
                return False
            try:
                await target.scroll_into_view_if_needed(timeout=4000)
                await self.safe_sleep(self.rng.uniform(0.15, 0.35))
                await target.hover(timeout=4000)
                await self.safe_sleep(self.rng.uniform(0.1, 0.25))
                await target.click(timeout=5000)
                return True
            except PlaywrightError as err:
                self._wrap_error(err)
                logger.debug("[%s] safe_click retry %d/%d: %s", self.uid, attempt + 1, retries, err)
                await self.safe_sleep(0.4)
        if debug_label:
            await self.save_debug_snapshot(f"click_failed_{debug_label}")
        return False

    async def safe_hover(
        self,
        specs: Sequence[LocatorSpec],
        scope: str | Locator | None = None,
        timeout_sec: float = 5.0,
    ) -> Locator | None:
        self.ensure_alive()
        target = await self.find_visible(specs, scope=scope, timeout_sec=timeout_sec)
        if target is None:
            return None
        try:
            await target.scroll_into_view_if_needed(timeout=4000)
            await target.hover(timeout=4000)
            await self.safe_sleep(self.rng.uniform(0.35, 0.75))
            return target
        except PlaywrightError as err:
            self._wrap_error(err)
            return None

    async def safe_type(
        self,
        specs: Sequence[LocatorSpec],
        text: str,
        scope: str | Locator | None = None,
        timeout_sec: float = 6.0,
        clear: bool = True,
        apply_spintax: bool = True,
        submit_enter: bool = False,
        debug_label: str | None = None,
    ) -> bool:
        """
        Nhập văn bản an toàn cho cả `<input>`/`<textarea>` lẫn `div[role="textbox"][contenteditable="true"]`.
        Hỗ trợ Spintax `{A|B|C}`, dấu tiếng Việt & Emoji không bị mất ký tự.
        """
        self.ensure_alive()
        final_text = parse_spintax(text, self.rng) if apply_spintax else text
        target = await self.find_visible(specs, scope=scope, timeout_sec=timeout_sec)
        if target is None:
            if debug_label:
                await self.save_debug_snapshot(f"type_not_found_{debug_label}")
            return False

        try:
            await target.scroll_into_view_if_needed(timeout=4000)
            await target.click(timeout=5000)
            await self.safe_sleep(self.rng.uniform(0.15, 0.35))

            is_contenteditable = await target.evaluate(
                "el => el.isContentEditable || el.getAttribute('contenteditable') === 'true'"
            )
            if not is_contenteditable:
                if clear:
                    await target.fill("", timeout=4000)
                if any(ord(ch) > 127 for ch in final_text):
                    await target.fill(final_text, timeout=5000)
                else:
                    try:
                        await target.press_sequentially(
                            final_text,
                            delay=self.rng.randint(35, 90),
                            timeout=15000,
                        )
                    except PlaywrightError:
                        await target.fill(final_text, timeout=5000)
            else:
                if clear:
                    select_all = "Meta+a" if platform.system().lower() == "darwin" else "Control+a"
                    await self.page.keyboard.press(select_all)
                    await self.safe_sleep(0.08)
                    await self.page.keyboard.press("Backspace")
                    await self.safe_sleep(0.1)
                for ch in final_text:
                    self.ensure_alive()
                    await self.page.keyboard.insert_text(ch)
                    await self.safe_sleep(self.rng.uniform(0.03, 0.11))

            if submit_enter:
                await self.safe_sleep(self.rng.uniform(0.25, 0.55))
                await target.press("Enter", timeout=4000)
            return True
        except PlaywrightError as err:
            self._wrap_error(err)
            if debug_label:
                await self.save_debug_snapshot(f"type_failed_{debug_label}")
            return False

    async def human_scroll(
        self,
        direction: Literal["down", "up"] = "down",
        distance: int | None = None,
        steps: int = 3,
    ) -> None:
        """Cuộn trang bằng mouse wheel theo nhịp không đều kèm khoảng dừng đọc."""
        sign = 1 if direction == "down" else -1
        for _ in range(max(1, steps)):
            self.ensure_alive()
            delta = (distance // max(1, steps)) if distance else self.rng.randint(260, 620)
            try:
                await self.page.mouse.wheel(0, sign * delta)
            except PlaywrightError as err:
                self._wrap_error(err)
            await self.safe_sleep(self.rng.uniform(1.1, 2.9))

    # ---------- Global Guard: Auto-Dismiss Popups & Health Detector ----------

    async def dismiss_popups(self) -> int:
        """Tự đóng các popup bất ngờ (thông báo, Cookie, Lưu thông tin đăng nhập, Lúc khác/Not now)."""
        self.ensure_alive()
        dismissed = 0
        dialog_specs = [
            LocatorSpec(role="button", name=re.compile(r"^(lúc khác|not now|đóng|close|bỏ qua|skip|từ chối|decline|allow all cookies|chấp nhận tất cả|chỉ cho phép cookie thiết yếu)$", re.I)),
            LocatorSpec(css='[aria-label="Close"], [aria-label="Đóng"]'),
        ]
        try:
            dialogs = self.page.locator('[role="dialog"]')
            if (await dialogs.count()) > 0:
                if await self.safe_click(dialog_specs, scope='[role="dialog"]', timeout_sec=1.2, retries=0):
                    dismissed += 1
                    await self.safe_sleep(0.4)
        except PlaywrightError as err:
            self._wrap_error(err)
        return dismissed

    async def detect_health(self) -> AccountSessionStatus:
        """Phân loại ngay lập tức trạng thái hiện tại của trang Facebook."""
        self.ensure_alive()
        url = (self.page.url or "").lower()
        body = ""
        try:
            if await self.page.locator("body").count():
                body = (await self.page.locator("body").inner_text(timeout=4000))[:6000].lower()
        except PlaywrightError as err:
            self._wrap_error(err)

        # 1) Pre-auth CAPTCHA / xác minh người thật (bao gồm Arkose Labs MatchKey trên two_step_verification/authentication)
        if (
            "flow=pre_authentication" in url
            or "captcha" in url
            or "arkose" in url
            or any(
                k in body
                for k in (
                    "arkose labs",
                    "matchkey",
                    "verify you are human",
                    "xác minh bạn là người",
                    "prove you are human",
                    "chứng minh bạn là người",
                    "use the arrow",
                    "hãy sử dụng mũi tên",
                )
            )
        ):
            return AccountSessionStatus.PRE_AUTH_CAPTCHA

        # 2) Checkpoint 956 / 282
        if "checkpoint" in url or "disabled" in url:
            if "956" in url or "956" in body or "account has been locked" in body or "tài khoản của bạn đã bị khóa" in body:
                return AccountSessionStatus.CHECKPOINT_956
            return AccountSessionStatus.CHECKPOINT_282

        # 3) Action blocked (tạm chặn tính năng)
        if any(
            k in body
            for k in (
                "bạn tạm thời bị chặn",
                "you're temporarily blocked",
                "you’re temporarily blocked",
                "temporarily blocked from",
                "tạm thời bị hạn chế",
                "try again later",
            )
        ):
            return AccountSessionStatus.ACTION_BLOCKED

        # 4) 2FA: phân biệt màn hình phê duyệt thiết bị khác vs ô nhập mã 6 số
        if "two_step" in url or "two_factor" in url or "approvals" in url or any(
            k in body
            for k in (
                "check your notifications on another device",
                "kiểm tra thông báo trên thiết bị khác",
                "waiting for approval",
                "đang chờ phê duyệt",
                "enter the 6-digit code",
                "nhập mã gồm 6 chữ số",
                "two-factor authentication",
                "xác thực 2 yếu tố",
            )
        ):
            has_code_input = (
                await self.find_visible(
                    [
                        LocatorSpec(css='#approvals_code, input[name="approvals_code"], input[autocomplete="one-time-code"]'),
                        LocatorSpec(css='input[inputmode="numeric"], input[maxlength="6"], input[maxlength="8"], input[type="tel"], input[type="number"]'),
                        LocatorSpec(role="textbox", name=re.compile(r"code|mã|6|digit|số", re.I)),
                        LocatorSpec(placeholder=re.compile(r"code|mã|6|digit|số", re.I)),
                        LocatorSpec(css='form input[type="text"], input[type="text"]'),
                    ],
                    timeout_sec=0.8,
                )
                is not None
            )
            if has_code_input:
                return AccountSessionStatus.TWO_FACTOR_CODE_INPUT
            return AccountSessionStatus.TWO_FACTOR_APP_APPROVAL

        # 5) Màn hình lưu trình duyệt / tin cậy thiết bị
        if any(
            k in body
            for k in (
                "trust this device",
                "tin cậy thiết bị này",
                "save browser",
                "lưu trình duyệt",
                "remember browser",
            )
        ):
            return AccountSessionStatus.TRUST_DEVICE

        # 6) Logged out (/login hoặc form đăng nhập giao diện cũ & giao diện Meta mới)
        if "/login" in url or "login.php" in url:
            return AccountSessionStatus.LOGGED_OUT
        try:
            has_pass = await self.page.locator('input[name="pass"], #pass, input[type="password"]').count()
            has_email = await self.page.locator(
                'input[name="email"], #email, input[type="email"], input[autocomplete="username"], input[type="text"]'
            ).count()
            if has_pass > 0 and (
                has_email > 0
                or any(k in body for k in ("log in to facebook", "log into facebook", "đăng nhập facebook", "forgotten password", "forgot password"))
            ):
                return AccountSessionStatus.LOGGED_OUT
        except PlaywrightError as err:
            self._wrap_error(err)

        # 7) LIVE: có cookie phiên (c_user + xs) và vùng nội dung chính
        try:
            cookies = await self.page.context.cookies()
            has_c_user = any(c.get("name") == "c_user" and c.get("value") for c in cookies)
            has_xs = any(c.get("name") == "xs" and c.get("value") for c in cookies)
            has_main = (await self.page.locator('[role="main"], [role="feed"], [role="navigation"]').count()) > 0
            if has_c_user and has_xs and has_main:
                return AccountSessionStatus.LIVE
        except PlaywrightError as err:
            self._wrap_error(err)

        return AccountSessionStatus.UNKNOWN

    async def global_guard(self) -> AccountSessionStatus:
        """Chạy trước/sau mỗi bước quan trọng: tự đóng popup bất ngờ rồi trả về trạng thái sức khỏe trang."""
        await self.dismiss_popups()
        return await self.detect_health()

    # ---------- Debug Snapshot tự động ----------

    async def save_debug_snapshot(self, reason: str) -> Path | None:
        """Lưu ảnh chụp màn hình + URL + danh sách nút/input/dialog đang hiển thị vào logs/debug/{uid}/{timestamp}/."""
        try:
            if self.page.is_closed():
                return None
            ts = datetime.now().strftime("%Y%m%d_%H%M%S")
            safe_reason = re.sub(r"[^a-zA-Z0-9_-]", "_", reason)[:40]
            out_dir = self.debug_root / re.sub(r"[^a-zA-Z0-9_-]", "_", self.uid) / f"{ts}_{safe_reason}"
            out_dir.mkdir(parents=True, exist_ok=True)

            await self.page.screenshot(path=str(out_dir / "screenshot.png"), full_page=False)
            elements = await self.page.evaluate(
                """() => {
                    const els = Array.from(document.querySelectorAll('button, input, textarea, [role="button"], [role="textbox"], [role="dialog"]'));
                    return els
                      .filter((el) => {
                        const r = el.getBoundingClientRect();
                        return r.width > 2 && r.height > 2;
                      })
                      .slice(0, 40)
                      .map((el) => ({
                        tag: el.tagName.toLowerCase(),
                        role: el.getAttribute('role') || '',
                        name: el.getAttribute('name') || '',
                        ariaLabel: el.getAttribute('aria-label') || '',
                        placeholder: el.getAttribute('placeholder') || '',
                        text: (el.innerText || el.textContent || '').trim().slice(0, 80)
                      }));
                }"""
            )
            snapshot = {
                "uid": self.uid,
                "reason": reason,
                "url": self.page.url,
                "title": await self.page.title(),
                "visibleElements": elements,
            }
            (out_dir / "snapshot.json").write_text(json.dumps(snapshot, indent=2, ensure_ascii=False), encoding="utf-8")
            logger.warning("[%s] [SAFE_PAGE] Đã lưu Debug Snapshot: %s", self.uid, out_dir)
            return out_dir
        except Exception as err:
            logger.debug("[%s] [SAFE_PAGE] Không thể lưu Debug Snapshot: %s", self.uid, err)
            return None
