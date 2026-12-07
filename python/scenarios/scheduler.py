"""
Lịch chạy tự động theo khung giờ / ngày trong tuần (`fb-scenario-scheduler`):
- Chạy bất đồng bộ trên asyncio event loop, không gây đơ giao diện
- Hỗ trợ gom theo nhóm tài khoản (Category/Folder) và dừng sạch bằng `asyncio.Event`
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field
from datetime import datetime
from typing import Awaitable, Callable

logger = logging.getLogger("bincare.scheduler")


@dataclass
class ScheduledJob:
    job_id: str
    category: str
    hour: int
    minute: int
    days_of_week: set[int] = field(default_factory=lambda: {0, 1, 2, 3, 4, 5, 6})  # 0=Mon .. 6=Sun
    enabled: bool = True
    last_run_date: str | None = None

    def is_due(self, now: datetime) -> bool:
        if not self.enabled:
            return False
        if now.weekday() not in self.days_of_week:
            return False
        today_key = now.strftime("%Y-%m-%d")
        if self.last_run_date == today_key:
            return False
        return (now.hour, now.minute) >= (self.hour, self.minute)


class ScenarioScheduler:
    """Bộ lập lịch asyncio nhẹ cho các nhóm kịch bản nuôi tài khoản."""

    def __init__(self, poll_interval_sec: float = 15.0) -> None:
        self.poll_interval_sec = max(0.5, poll_interval_sec)
        self._jobs: dict[str, ScheduledJob] = {}

    def add_job(self, job: ScheduledJob) -> None:
        self._jobs[job.job_id] = job

    def remove_job(self, job_id: str) -> None:
        self._jobs.pop(job_id, None)

    def get_due_jobs(self, now: datetime | None = None) -> list[ScheduledJob]:
        current = now or datetime.now()
        return [job for job in self._jobs.values() if job.is_due(current)]

    async def tick(
        self,
        runner: Callable[[ScheduledJob], Awaitable[None]],
        now: datetime | None = None,
    ) -> list[str]:
        """Chạy tất cả job đến hạn tại thời điểm `now` và đánh dấu đã chạy trong ngày."""
        current = now or datetime.now()
        today_key = current.strftime("%Y-%m-%d")
        executed: list[str] = []
        for job in self.get_due_jobs(current):
            logger.info("[-] [SCHEDULER] Kích hoạt lịch '%s' (nhóm: %s)", job.job_id, job.category)
            job.last_run_date = today_key
            await runner(job)
            executed.append(job.job_id)
        return executed

    async def run_forever(
        self,
        runner: Callable[[ScheduledJob], Awaitable[None]],
        stop_event: asyncio.Event,
    ) -> None:
        while not stop_event.is_set():
            await self.tick(runner)
            try:
                await asyncio.wait_for(stop_event.wait(), timeout=self.poll_interval_sec)
            except asyncio.TimeoutError:
                continue
