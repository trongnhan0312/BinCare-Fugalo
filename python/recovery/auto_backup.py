"""
Auto-Backup tài khoản định kỳ khi đạt trạng thái LIVE (`fb-checkpoint-recovery`):
- Trích xuất cookie `.facebook.com` mới nhất, thời điểm LIVE gần nhất và thông tin hồ sơ sẵn có trên trang
- Ghi file JSON nguyên tử (atomic temp + os.replace) vào `backups/{uid}.json`
"""

from __future__ import annotations

import json
import logging
import os
import re
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from browser_engine.login_flow import extract_fb_cookies
from browser_engine.safe_page import SafeFBPage

logger = logging.getLogger("bincare.auto_backup")


@dataclass
class AccountBackupSnapshot:
    uid: str
    last_live_at: float
    url: str
    cookies: list[dict[str, Any]] = field(default_factory=list)
    display_name: str | None = None
    email: str | None = None
    birthday: str | None = None
    friends_sample: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


async def capture_live_backup(
    fb_page: SafeFBPage,
    uid: str,
    email: str | None = None,
    include_all_cookies: bool = False,
) -> AccountBackupSnapshot:
    """Thu thập snapshot sao lưu khi tài khoản đang ở trạng thái LIVE."""
    fb_page.ensure_alive()
    cookies = await extract_fb_cookies(fb_page.page.context, include_all=include_all_cookies)

    display_name: str | None = None
    try:
        title = (await fb_page.page.title() or "").strip()
        if title and "facebook" not in title.lower():
            display_name = title[:120]
    except Exception:
        display_name = None

    snapshot = AccountBackupSnapshot(
        uid=uid,
        last_live_at=time.time(),
        url=fb_page.page.url,
        cookies=cookies,
        display_name=display_name,
        email=email,
    )
    logger.info("[%s] [BACKUP] Đã trích xuất Auto-Backup (%d cookies)", uid, len(cookies))
    return snapshot


def save_backup_snapshot(snapshot: AccountBackupSnapshot, backups_dir: Path) -> Path:
    """Ghi nguyên tử bản sao lưu xuống `backups/{uid}.json` tránh lỗi hỏng file khi chạy đa luồng."""
    backups_dir.mkdir(parents=True, exist_ok=True)
    safe_uid = re.sub(r"[^a-zA-Z0-9_-]", "_", snapshot.uid)
    target = backups_dir / f"{safe_uid}.json"
    tmp_path = backups_dir / f".{safe_uid}.{os.getpid()}.tmp"

    tmp_path.write_text(json.dumps(snapshot.to_dict(), indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp_path, target)
    logger.info("[%s] [BACKUP] Đã lưu Auto-Backup: %s", snapshot.uid, target)
    return target
