"""
Các tác vụ tương tác Facebook chuẩn hóa qua SafeFBPage (không gọi trực tiếp selector rời rạc):
- Tất cả tương tác bài viết đều dùng Scope Isolation (`[role="article"]`)
- Luôn chạy `global_guard()` trước và sau mỗi tác vụ; gặp Checkpoint / Action Blocked / Logged Out dừng ngay
- Hỗ trợ Spintax cho comment, nhịp nghỉ ngẫu nhiên theo seed của UID
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from typing import Any, Sequence

from .base import AccountSessionStatus, BrowserClosedError, StopRequestedError
from .safe_page import LocatorSpec, SafeFBPage

logger = logging.getLogger("bincare.fb_actions")

_STOP_STATUSES = {
    AccountSessionStatus.ACTION_BLOCKED,
    AccountSessionStatus.CHECKPOINT_956,
    AccountSessionStatus.CHECKPOINT_282,
    AccountSessionStatus.LOGGED_OUT,
    AccountSessionStatus.PRE_AUTH_CAPTCHA,
    AccountSessionStatus.NEED_CAPTCHA,
}

_REACTION_LABELS: dict[str, re.Pattern[str]] = {
    "like": re.compile(r"^(thích|like)$", re.I),
    "love": re.compile(r"^(yêu thích|love)$", re.I),
    "care": re.compile(r"^(thương thương|care)$", re.I),
    "haha": re.compile(r"^haha$", re.I),
    "wow": re.compile(r"^wow$", re.I),
    "sad": re.compile(r"^(buồn|sad)$", re.I),
    "angry": re.compile(r"^(phẫn nộ|angry)$", re.I),
}

_LIKE_BTN_SPECS = [
    LocatorSpec(role="button", name=re.compile(r"^(thích|like)$", re.I)),
    LocatorSpec(css='[aria-label="Thích"], [aria-label="Like"]'),
]

_COMMENT_BTN_SPECS = [
    LocatorSpec(role="button", name=re.compile(r"bình luận|viết bình luận|comment|leave a comment", re.I)),
]

_COMMENT_INPUT_SPECS = [
    LocatorSpec(role="textbox", name=re.compile(r"viết bình luận|write a comment|bình luận|comment", re.I)),
    LocatorSpec(css='div[role="textbox"][contenteditable="true"]'),
]

_NOTIF_BTN_SPECS = [
    LocatorSpec(role="button", name=re.compile(r"thông báo|notifications", re.I)),
    LocatorSpec(role="link", name=re.compile(r"thông báo|notifications", re.I)),
]

_JOIN_GROUP_SPECS = [
    LocatorSpec(role="button", name=re.compile(r"tham gia nhóm|join group", re.I)),
]

_SEARCH_INPUT_SPECS = [
    LocatorSpec(role="combobox", name=re.compile(r"tìm kiếm trên facebook|search facebook", re.I)),
    LocatorSpec(placeholder=re.compile(r"tìm kiếm trên facebook|search facebook", re.I)),
    LocatorSpec(css='input[type="search"]'),
]


@dataclass
class ActionOutcome:
    action: str
    ok: bool
    status: AccountSessionStatus
    detail: str = ""


async def _pick_visible_article(fb_page: SafeFBPage):
    """Chọn một thẻ bài viết `[role="article"]` đang hiển thị trong viewport."""
    fb_page.ensure_alive()
    articles = fb_page.page.locator('[role="article"]')
    count = await articles.count()
    if count <= 0:
        return None
    limit = min(count, 6)
    indices = list(range(limit))
    fb_page.rng.shuffle(indices)
    for idx in indices:
        candidate = articles.nth(idx)
        try:
            if await candidate.is_visible():
                return candidate
        except Exception:
            continue
    return None


async def action_view_feed(fb_page: SafeFBPage, scrolls: int = 3) -> ActionOutcome:
    """Lướt Newsfeed tự nhiên, dừng đọc ngẫu nhiên giữa các lần cuộn."""
    status = await fb_page.global_guard()
    if status in _STOP_STATUSES:
        return ActionOutcome("view_feed", False, status, f"Dừng do trạng thái {status.value}")

    if "facebook.com" not in fb_page.page.url.lower():
        await fb_page.safe_goto("https://www.facebook.com/")
        await fb_page.safe_sleep(fb_page.rng.uniform(2.0, 3.5))

    await fb_page.human_scroll(steps=max(1, scrolls))
    status = await fb_page.global_guard()
    return ActionOutcome("view_feed", status not in _STOP_STATUSES, status, f"Đã lướt feed {max(1, scrolls)} nhịp")


async def action_like_post(fb_page: SafeFBPage, reaction: str = "Like") -> ActionOutcome:
    """Thích hoặc thả cảm xúc vào một bài viết trong `[role="article"]`."""
    status = await fb_page.global_guard()
    if status in _STOP_STATUSES:
        return ActionOutcome("like_post", False, status, f"Dừng do trạng thái {status.value}")

    await fb_page.human_scroll(steps=1)
    article = await _pick_visible_article(fb_page)
    if article is None:
        return ActionOutcome("like_post", False, status, "Không tìm thấy bài viết khả dụng trên feed")

    reaction_key = reaction.strip().lower()
    if reaction_key != "like" and reaction_key in _REACTION_LABELS:
        hovered = await fb_page.safe_hover(_LIKE_BTN_SPECS, scope=article, timeout_sec=5.0)
        if hovered is not None:
            react_specs = [LocatorSpec(role="button", name=_REACTION_LABELS[reaction_key])]
            if await fb_page.safe_click(react_specs, timeout_sec=4.0, debug_label=f"react_{reaction_key}"):
                await fb_page.safe_sleep(fb_page.rng.uniform(1.0, 2.2))
                status = await fb_page.global_guard()
                return ActionOutcome("like_post", status not in _STOP_STATUSES, status, f"Đã thả {reaction}")

    clicked = await fb_page.safe_click(_LIKE_BTN_SPECS, scope=article, timeout_sec=5.0, debug_label="like_post")
    await fb_page.safe_sleep(fb_page.rng.uniform(1.0, 2.2))
    status = await fb_page.global_guard()
    return ActionOutcome(
        "like_post",
        clicked and status not in _STOP_STATUSES,
        status,
        "Đã nhấn Thích bài viết" if clicked else "Không tìm thấy nút Thích trong bài viết",
    )


async def action_comment_post(fb_page: SafeFBPage, comment_text: str) -> ActionOutcome:
    """Bình luận vào một bài viết trên feed (hỗ trợ Spintax & contenteditable)."""
    status = await fb_page.global_guard()
    if status in _STOP_STATUSES:
        return ActionOutcome("comment_post", False, status, f"Dừng do trạng thái {status.value}")

    if not comment_text.strip():
        return ActionOutcome("comment_post", False, status, "Nội dung bình luận rỗng")

    article = await _pick_visible_article(fb_page)
    if article is None:
        return ActionOutcome("comment_post", False, status, "Không tìm thấy bài viết để bình luận")

    await fb_page.safe_click(_COMMENT_BTN_SPECS, scope=article, timeout_sec=4.0)
    await fb_page.safe_sleep(fb_page.rng.uniform(0.8, 1.6))

    typed = await fb_page.safe_type(
        _COMMENT_INPUT_SPECS,
        comment_text,
        scope=article,
        timeout_sec=5.0,
        clear=False,
        apply_spintax=True,
        submit_enter=True,
        debug_label="comment_input",
    )
    if not typed:
        # Fallback: một số bài viết mở hộp bình luận trong modal dialog
        typed = await fb_page.safe_type(
            _COMMENT_INPUT_SPECS,
            comment_text,
            scope='[role="dialog"]',
            timeout_sec=4.0,
            clear=False,
            apply_spintax=True,
            submit_enter=True,
            debug_label="comment_dialog_input",
        )

    await fb_page.safe_sleep(fb_page.rng.uniform(1.8, 3.2))
    status = await fb_page.global_guard()
    return ActionOutcome(
        "comment_post",
        typed and status not in _STOP_STATUSES,
        status,
        "Đã gửi bình luận" if typed else "Không tìm thấy ô nhập bình luận",
    )


async def action_watch_reels(fb_page: SafeFBPage, count: int = 2) -> ActionOutcome:
    """Xem Facebook Reels với thời lượng xem tự nhiên."""
    status = await fb_page.global_guard()
    if status in _STOP_STATUSES:
        return ActionOutcome("watch_reels", False, status, f"Dừng do trạng thái {status.value}")

    await fb_page.safe_goto("https://www.facebook.com/reel/")
    await fb_page.safe_sleep(fb_page.rng.uniform(3.0, 5.0))

    total = max(1, count)
    for idx in range(total):
        status = await fb_page.global_guard()
        if status in _STOP_STATUSES:
            return ActionOutcome("watch_reels", False, status, f"Dừng khi xem reel #{idx + 1}: {status.value}")
        await fb_page.safe_sleep(fb_page.rng.uniform(5.0, 9.5))
        if idx < total - 1:
            await fb_page.page.keyboard.press("ArrowDown")
            await fb_page.safe_sleep(fb_page.rng.uniform(1.2, 2.5))

    status = await fb_page.global_guard()
    return ActionOutcome("watch_reels", status not in _STOP_STATUSES, status, f"Đã xem {total} Reels")


async def action_view_notifications(fb_page: SafeFBPage) -> ActionOutcome:
    """Mở bảng thông báo và lướt nhanh."""
    status = await fb_page.global_guard()
    if status in _STOP_STATUSES:
        return ActionOutcome("view_notifications", False, status, f"Dừng do trạng thái {status.value}")

    clicked = await fb_page.safe_click(_NOTIF_BTN_SPECS, timeout_sec=5.0, debug_label="notifications")
    if clicked:
        await fb_page.safe_sleep(fb_page.rng.uniform(2.5, 4.5))
        await fb_page.page.keyboard.press("Escape")
        await fb_page.safe_sleep(fb_page.rng.uniform(0.6, 1.2))
    status = await fb_page.global_guard()
    return ActionOutcome(
        "view_notifications",
        clicked and status not in _STOP_STATUSES,
        status,
        "Đã xem thông báo" if clicked else "Không tìm thấy nút Thông báo",
    )


async def action_join_group(fb_page: SafeFBPage, group_url: str) -> ActionOutcome:
    """Mở URL nhóm và nhấn Tham gia nhóm nếu chưa tham gia."""
    status = await fb_page.global_guard()
    if status in _STOP_STATUSES:
        return ActionOutcome("join_group", False, status, f"Dừng do trạng thái {status.value}")

    await fb_page.safe_goto(group_url)
    await fb_page.safe_sleep(fb_page.rng.uniform(2.0, 3.5))
    clicked = await fb_page.safe_click(_JOIN_GROUP_SPECS, timeout_sec=6.0, debug_label="join_group")
    await fb_page.safe_sleep(fb_page.rng.uniform(1.5, 2.8))
    status = await fb_page.global_guard()
    return ActionOutcome(
        "join_group",
        clicked and status not in _STOP_STATUSES,
        status,
        f"Đã gửi yêu cầu tham gia {group_url}" if clicked else "Không thấy nút Tham gia nhóm (có thể đã tham gia)",
    )


async def action_search_keyword(fb_page: SafeFBPage, keyword: str) -> ActionOutcome:
    """Tìm kiếm từ khóa trên thanh tìm kiếm Facebook và lướt kết quả."""
    status = await fb_page.global_guard()
    if status in _STOP_STATUSES:
        return ActionOutcome("search_keyword", False, status, f"Dừng do trạng thái {status.value}")

    typed = await fb_page.safe_type(
        _SEARCH_INPUT_SPECS,
        keyword,
        apply_spintax=True,
        submit_enter=True,
        debug_label="search_keyword",
    )
    if typed:
        await fb_page.safe_sleep(fb_page.rng.uniform(2.5, 4.0))
        await fb_page.human_scroll(steps=2)
    status = await fb_page.global_guard()
    return ActionOutcome(
        "search_keyword",
        typed and status not in _STOP_STATUSES,
        status,
        f"Đã tìm kiếm từ khóa '{keyword}'" if typed else "Không tìm thấy thanh tìm kiếm",
    )


async def run_action_sequence(
    fb_page: SafeFBPage,
    actions: Sequence[dict[str, Any]],
) -> list[ActionOutcome]:
    """
    Chạy tuần tự danh sách tác vụ Facebook qua SafeFBPage.
    Tự động dừng toàn bộ chuỗi nếu gặp Checkpoint, Action Blocked, Logged Out hoặc đóng trình duyệt.
    """
    outcomes: list[ActionOutcome] = []
    for item in actions:
        action_type = str(item.get("type", "")).strip().lower()
        try:
            if action_type == "view_feed":
                outcome = await action_view_feed(fb_page, scrolls=int(item.get("scrolls", 3)))
            elif action_type == "like_post":
                outcome = await action_like_post(fb_page, reaction=str(item.get("reaction", "Like")))
            elif action_type == "comment_post":
                outcome = await action_comment_post(fb_page, comment_text=str(item.get("text", "")))
            elif action_type == "watch_reels":
                outcome = await action_watch_reels(fb_page, count=int(item.get("count", 2)))
            elif action_type == "view_notifications":
                outcome = await action_view_notifications(fb_page)
            elif action_type == "join_group":
                outcome = await action_join_group(fb_page, group_url=str(item.get("groupUrl", "")))
            elif action_type == "search_keyword":
                outcome = await action_search_keyword(fb_page, keyword=str(item.get("keyword", "")))
            else:
                logger.warning("[%s] Bỏ qua tác vụ không hỗ trợ: %s", fb_page.uid, action_type)
                continue

            outcomes.append(outcome)
            logger.info("[%s] [ACTIONS] %s -> ok=%s (%s)", fb_page.uid, outcome.action, outcome.ok, outcome.detail)

            if outcome.status in _STOP_STATUSES:
                logger.warning("[%s] [ACTIONS] Dừng chuỗi tác vụ do trạng thái %s", fb_page.uid, outcome.status.value)
                break

            await fb_page.safe_sleep(fb_page.rng.uniform(1.5, 3.5))
        except (BrowserClosedError, StopRequestedError) as err:
            logger.warning("[%s] [ACTIONS] Dừng chuỗi tác vụ: %s", fb_page.uid, err)
            outcomes.append(ActionOutcome(action_type or "unknown", False, AccountSessionStatus.UNKNOWN, str(err)))
            break

    return outcomes
