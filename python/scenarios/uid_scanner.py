"""
Module quét UID người dùng tương tác bài viết / thành viên nhóm qua SafeFBPage:
- Không dùng class CSS obfuscated của Facebook; chỉ trích xuất từ thuộc tính href chuẩn
  (`profile.php?id=...`, `/user/<uid>/`, `data-uid`)
- Cuộn tự nhiên qua `SafeFBPage.human_scroll()` và bảo vệ vòng đời bằng `ensure_alive()`
"""

from __future__ import annotations

import logging
import re

from browser_engine.safe_page import SafeFBPage

logger = logging.getLogger("bincare.uid_scanner")

_UID_FROM_HREF_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"[?&]id=(\d{8,20})\b"),
    re.compile(r"/user/(\d{8,20})(?:/|\?|$)"),
    re.compile(r"/people/[^/]+/(\d{8,20})(?:/|\?|$)"),
)


def extract_uids_from_hrefs(hrefs: list[str], limit: int = 100) -> list[str]:
    """Lọc danh sách UID số duy nhất từ tập URL hồ sơ Facebook."""
    seen: set[str] = set()
    result: list[str] = []
    for href in hrefs:
        if not href:
            continue
        for pat in _UID_FROM_HREF_PATTERNS:
            m = pat.search(href)
            if m:
                uid = m.group(1)
                if uid not in seen:
                    seen.add(uid)
                    result.append(uid)
                    if len(result) >= limit:
                        return result
                break
    return result


async def scan_uids_from_page(
    fb_page: SafeFBPage,
    target_url: str,
    max_scrolls: int = 3,
    max_uids: int = 100,
) -> list[str]:
    """Mở URL bài viết/nhóm trên SafeFBPage, cuộn tự nhiên và quét danh sách UID duy nhất."""
    fb_page.ensure_alive()
    await fb_page.safe_goto(target_url)
    await fb_page.safe_sleep(fb_page.rng.uniform(1.0, 2.0))

    collected: list[str] = []
    seen: set[str] = set()

    for step in range(max(1, max_scrolls)):
        fb_page.ensure_alive()
        hrefs: list[str] = await fb_page.page.evaluate(
            """() => Array.from(document.querySelectorAll('a[href]'))
                .map(a => a.getAttribute('href') || '')
                .filter(Boolean)"""
        )
        for uid in extract_uids_from_hrefs(hrefs, limit=max_uids):
            if uid not in seen:
                seen.add(uid)
                collected.append(uid)
                if len(collected) >= max_uids:
                    logger.info("[%s] [UID_SCAN] Đạt giới hạn %d UID tại %s", fb_page.uid, len(collected), target_url)
                    return collected

        if step < max_scrolls - 1:
            await fb_page.human_scroll(steps=1)

    logger.info("[%s] [UID_SCAN] Quét được %d UID duy nhất từ %s", fb_page.uid, len(collected), target_url)
    return collected
