"""
Rate Limiter & Cooldown theo UID (`fb-scenario-scheduler`):
- Giới hạn hành động theo giờ và theo ngày cho từng UID, tách ngưỡng theo Warm-up Stage
- Lưu bền vững nguyên tử xuống JSON (`rate_limits.json`)
- Tự động kích hoạt COOLDOWN (mặc định 24h) khi phát hiện `ACTION_BLOCKED`
"""

from __future__ import annotations

import json
import logging
import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

logger = logging.getLogger("bincare.rate_limiter")


@dataclass(frozen=True)
class ActionLimit:
    per_hour: int
    per_day: int


# Hạn mức mặc định an toàn theo từng Warm-up Stage (1: Nick mới, 2: Làm ấm, 3: Nick cứng)
DEFAULT_STAGE_LIMITS: dict[int, dict[str, ActionLimit]] = {
    1: {
        "like_post": ActionLimit(per_hour=0, per_day=0),
        "comment_post": ActionLimit(per_hour=0, per_day=0),
        "share_group": ActionLimit(per_hour=0, per_day=0),
        "join_group": ActionLimit(per_hour=0, per_day=0),
    },
    2: {
        "like_post": ActionLimit(per_hour=8, per_day=25),
        "comment_post": ActionLimit(per_hour=0, per_day=0),
        "share_group": ActionLimit(per_hour=0, per_day=0),
        "join_group": ActionLimit(per_hour=2, per_day=4),
    },
    3: {
        "like_post": ActionLimit(per_hour=20, per_day=80),
        "comment_post": ActionLimit(per_hour=6, per_day=20),
        "share_group": ActionLimit(per_hour=4, per_day=12),
        "join_group": ActionLimit(per_hour=4, per_day=10),
    },
}


class AccountRateLimiter:
    """Theo dõi bộ đếm hành động theo giờ/ngày và trạng thái Cooldown cho từng UID."""

    def __init__(
        self,
        state_file: Path | None = None,
        stage_limits: dict[int, dict[str, ActionLimit]] | None = None,
    ) -> None:
        self.state_file = state_file
        self.stage_limits = stage_limits or DEFAULT_STAGE_LIMITS
        self._data: dict[str, dict[str, Any]] = {}
        self._load()

    def _load(self) -> None:
        if not self.state_file or not self.state_file.exists():
            return
        try:
            loaded = json.loads(self.state_file.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                self._data = loaded
        except Exception as err:
            logger.warning("[-] [RATE_LIMIT] Không đọc được state file, khởi tạo mới: %s", err)
            self._data = {}

    def _save(self) -> None:
        if not self.state_file:
            return
        self.state_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.state_file.parent / f".{self.state_file.name}.{os.getpid()}.tmp"
        tmp.write_text(json.dumps(self._data, indent=2, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, self.state_file)

    def _get_uid_entry(self, uid: str) -> dict[str, Any]:
        entry = self._data.get(uid)
        if not isinstance(entry, dict):
            entry = {"actions": {}, "cooldown_until": 0.0, "cooldown_reason": ""}
            self._data[uid] = entry
        return entry

    def is_in_cooldown(self, uid: str, now: float | None = None) -> tuple[bool, float]:
        ts = now if now is not None else time.time()
        entry = self._get_uid_entry(uid)
        until = float(entry.get("cooldown_until") or 0.0)
        if until > ts:
            return True, until - ts
        return False, 0.0

    def trigger_cooldown(
        self,
        uid: str,
        hours: float = 24.0,
        reason: str = "ACTION_BLOCKED",
        now: float | None = None,
    ) -> float:
        ts = now if now is not None else time.time()
        until = ts + max(0.1, hours) * 3600.0
        entry = self._get_uid_entry(uid)
        entry["cooldown_until"] = until
        entry["cooldown_reason"] = reason
        self._save()
        logger.warning("[%s] [RATE_LIMIT] Kích hoạt COOLDOWN %.1fh (lý do: %s)", uid, hours, reason)
        return until

    def can_perform(
        self,
        uid: str,
        action_type: str,
        stage: int = 3,
        now: float | None = None,
    ) -> tuple[bool, str]:
        ts = now if now is not None else time.time()
        in_cd, rem = self.is_in_cooldown(uid, now=ts)
        if in_cd:
            return False, f"Tài khoản đang COOLDOWN (còn {rem / 3600.0:.1f}h)"

        limits_for_stage = self.stage_limits.get(stage, self.stage_limits[3])
        limit = limits_for_stage.get(action_type)
        if limit is None:
            return True, "OK"

        if limit.per_hour <= 0 or limit.per_day <= 0:
            return False, f"Hành động '{action_type}' bị khóa ở Warm-up Stage {stage}"

        entry = self._get_uid_entry(uid)
        raw_times: list[float] = [float(t) for t in (entry.get("actions", {}).get(action_type) or [])]
        day_cutoff = ts - 86400.0
        hour_cutoff = ts - 3600.0
        recent_day = [t for t in raw_times if t >= day_cutoff]
        recent_hour = [t for t in recent_day if t >= hour_cutoff]

        if len(recent_hour) >= limit.per_hour:
            return False, f"Đạt giới hạn giờ cho '{action_type}' ({len(recent_hour)}/{limit.per_hour})"
        if len(recent_day) >= limit.per_day:
            return False, f"Đạt giới hạn ngày cho '{action_type}' ({len(recent_day)}/{limit.per_day})"
        return True, "OK"

    def record_action(self, uid: str, action_type: str, now: float | None = None) -> None:
        ts = now if now is not None else time.time()
        entry = self._get_uid_entry(uid)
        actions_map: dict[str, list[float]] = entry.setdefault("actions", {})
        day_cutoff = ts - 86400.0
        kept = [float(t) for t in actions_map.get(action_type, []) if float(t) >= day_cutoff]
        kept.append(ts)
        actions_map[action_type] = kept
        self._save()
