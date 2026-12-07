"""
Bộ máy kịch bản nuôi tài khoản theo giai đoạn (`fb-scenario-scheduler`):
- Warm-up Stages:
  * Stage 1 (Ngày 1–3): chỉ view_feed, watch_reels, view_notifications
  * Stage 2 (Ngày 4–7): mở thêm like_post, search_keyword, join_group giới hạn
  * Stage 3 (>7 ngày): mở toàn bộ tác vụ (comment_post, share_group, scan_uid, ...)
- Bộ trộn hành động (Action Shuffler) + kiểm tra Rate Limiter + tự kích hoạt Cooldown 24h nếu ACTION_BLOCKED
"""

from __future__ import annotations

import logging
import random
from enum import IntEnum
from typing import Any, Sequence

from browser_engine.base import AccountSessionStatus, BrowserClosedError, StopRequestedError
from browser_engine.fb_actions import (
    ActionOutcome,
    action_comment_post,
    action_join_group,
    action_like_post,
    action_search_keyword,
    action_view_feed,
    action_view_notifications,
    action_watch_reels,
)
from browser_engine.safe_page import SafeFBPage
from .content_engine import BaseCommentGenerator, SpintaxCommentGenerator
from .rate_limiter import AccountRateLimiter

logger = logging.getLogger("bincare.warmup")


class WarmupStage(IntEnum):
    STAGE_1_NEW = 1       # 1–3 ngày: lướt nhẹ, xem reels, đọc thông báo
    STAGE_2_WARMING = 2   # 4–7 ngày: thêm thả cảm xúc, tìm kiếm, join group giới hạn
    STAGE_3_MATURE = 3    # >7 ngày: mở toàn bộ kịch bản seeding/tương tác


STAGE_ALLOWED_ACTIONS: dict[WarmupStage, set[str]] = {
    WarmupStage.STAGE_1_NEW: {"view_feed", "watch_reels", "view_notifications"},
    WarmupStage.STAGE_2_WARMING: {
        "view_feed",
        "watch_reels",
        "view_notifications",
        "like_post",
        "search_keyword",
        "join_group",
    },
    WarmupStage.STAGE_3_MATURE: {
        "view_feed",
        "watch_reels",
        "view_notifications",
        "like_post",
        "search_keyword",
        "join_group",
        "comment_post",
    },
}

_HARD_STOP_STATUSES = {
    AccountSessionStatus.ACTION_BLOCKED,
    AccountSessionStatus.CHECKPOINT_956,
    AccountSessionStatus.CHECKPOINT_282,
    AccountSessionStatus.LOGGED_OUT,
    AccountSessionStatus.PRE_AUTH_CAPTCHA,
    AccountSessionStatus.NEED_CAPTCHA,
}


def determine_warmup_stage(age_days: int) -> WarmupStage:
    if age_days <= 3:
        return WarmupStage.STAGE_1_NEW
    if age_days <= 7:
        return WarmupStage.STAGE_2_WARMING
    return WarmupStage.STAGE_3_MATURE


def build_shuffled_scenario(
    stage: WarmupStage,
    requested_actions: Sequence[dict[str, Any]],
    seed: int | None = None,
) -> list[dict[str, Any]]:
    """Lọc các tác vụ hợp lệ theo Warm-up Stage và xáo trộn thứ tự tự nhiên."""
    allowed = STAGE_ALLOWED_ACTIONS[stage]
    filtered = [
        dict(item)
        for item in requested_actions
        if str(item.get("type", "")).strip().lower() in allowed
    ]
    rng = random.Random(seed) if seed is not None else random.Random()
    rng.shuffle(filtered)
    return filtered


async def run_managed_scenario(
    fb_page: SafeFBPage,
    uid: str,
    stage: WarmupStage,
    actions: Sequence[dict[str, Any]],
    rate_limiter: AccountRateLimiter,
    comment_generator: BaseCommentGenerator | None = None,
    shuffle: bool = True,
    cooldown_hours_on_block: float = 24.0,
) -> list[ActionOutcome]:
    """Chạy kịch bản nuôi tài khoản có kiểm soát Warm-up Stage, Rate Limit và Cooldown."""
    in_cd, rem = rate_limiter.is_in_cooldown(uid)
    if in_cd:
        msg = f"Bỏ qua kịch bản vì UID {uid} đang COOLDOWN (còn {rem / 3600.0:.1f}h)"
        logger.warning("[%s] [SCENARIO] %s", uid, msg)
        return [ActionOutcome("cooldown_skip", False, AccountSessionStatus.ACTION_BLOCKED, msg)]

    plan = (
        build_shuffled_scenario(stage, actions, seed=fb_page.rng.randint(1, 10**9))
        if shuffle
        else [dict(a) for a in actions if str(a.get("type", "")).strip().lower() in STAGE_ALLOWED_ACTIONS[stage]]
    )
    gen = comment_generator or SpintaxCommentGenerator()
    outcomes: list[ActionOutcome] = []

    for item in plan:
        action_type = str(item.get("type", "")).strip().lower()
        allowed, reason = rate_limiter.can_perform(uid, action_type, stage=int(stage))
        if not allowed:
            logger.info("[%s] [SCENARIO] Bỏ qua '%s': %s", uid, action_type, reason)
            outcomes.append(ActionOutcome(action_type, False, AccountSessionStatus.LIVE, reason))
            continue

        try:
            if action_type == "view_feed":
                outcome = await action_view_feed(fb_page, scrolls=int(item.get("scrolls", 3)))
            elif action_type == "like_post":
                outcome = await action_like_post(fb_page, reaction=str(item.get("reaction", "Like")))
            elif action_type == "comment_post":
                raw_text = str(item.get("text", ""))
                context_hint = str(item.get("contextText", ""))
                final_text = await gen.generate(context_hint, raw_text, rng=fb_page.rng)
                outcome = await action_comment_post(fb_page, comment_text=final_text)
            elif action_type == "watch_reels":
                outcome = await action_watch_reels(fb_page, count=int(item.get("count", 2)))
            elif action_type == "view_notifications":
                outcome = await action_view_notifications(fb_page)
            elif action_type == "join_group":
                outcome = await action_join_group(fb_page, group_url=str(item.get("groupUrl", "")))
            elif action_type == "search_keyword":
                outcome = await action_search_keyword(fb_page, keyword=str(item.get("keyword", "")))
            else:
                continue

            outcomes.append(outcome)
            if outcome.status == AccountSessionStatus.ACTION_BLOCKED:
                rate_limiter.trigger_cooldown(uid, hours=cooldown_hours_on_block, reason="ACTION_BLOCKED")
                break
            if outcome.status in _HARD_STOP_STATUSES:
                logger.warning("[%s] [SCENARIO] Dừng kịch bản do trạng thái %s", uid, outcome.status.value)
                break
            if outcome.ok:
                rate_limiter.record_action(uid, action_type)

            await fb_page.safe_sleep(fb_page.rng.uniform(1.5, 3.5))
        except (BrowserClosedError, StopRequestedError) as err:
            logger.warning("[%s] [SCENARIO] Dừng kịch bản: %s", uid, err)
            outcomes.append(ActionOutcome(action_type, False, AccountSessionStatus.UNKNOWN, str(err)))
            break

    return outcomes
