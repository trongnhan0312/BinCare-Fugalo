#!/usr/bin/env python3
"""
BinCare — Camoufox Sidecar Worker (Python 3.11+)
Cầu nối giữa Electron Main Process (Node.js) và CamoufoxEngine + SafeFBPage (Python Async).
Hỗ trợ chạy đơn lẻ hoặc nhiều tài khoản song song qua asyncio.Semaphore,
hỗ trợ các chế độ:
- "session" (mặc định, tương thích ngược): nạp cookie, kiểm tra sức khỏe bằng SafeFBPage, lướt feed / chạy actions nếu LIVE
- "login": chạy State-Machine đăng nhập (cookie -> clear_cookies nếu chết -> user/pass -> 2FA -> trust device)
- "actions": đảm bảo phiên LIVE rồi chạy chuỗi tác vụ Facebook qua SafeFBPage
"""

from __future__ import annotations

import asyncio
import json
import logging
import signal
import sys
from pathlib import Path
from typing import Any

# Ép UTF-8 cho stdin/stdout/stderr trên Windows (tránh lỗi UnicodeEncodeError cp1252 khi in tiếng Việt/Emoji)
for _stream in (sys.stdin, sys.stdout, sys.stderr):
    try:
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

# Cho phép import gói python/browser_engine bất kể CWD
sys.path.insert(0, str(Path(__file__).resolve().parent))

from browser_engine import (
    AccountConfig,
    AccountSessionStatus,
    BrowserClosedError,
    CamoufoxEngine,
    ProxyConfig,
    SafeFBPage,
    StopRequestedError,
    deterministic_seed,
    extract_fb_cookies,
    inject_cookies,
    login_state_machine,
    run_action_sequence,
)
from proxy_manager import (
    ProxyHealthResult,
    ProxyUnavailableError,
    RotatingProxyProvider,
    ensure_proxy_alive,
    parse_proxy_string,
)
from recovery import (
    BaseMailOtpClient,
    ImapMailOtpClient,
    MicrosoftGraphOAuth2MailClient,
    WebmailApiOtpClient,
    capture_live_backup,
    recover_checkpoint_282,
    recover_checkpoint_956,
    save_backup_snapshot,
)
from scenarios import (
    AccountRateLimiter,
    OpenAICompatibleCommentGenerator,
    SpintaxCommentGenerator,
    WarmupStage,
    determine_warmup_stage,
    run_managed_scenario,
    scan_uids_from_page,
)

logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] %(levelname)s %(message)s",
    stream=sys.stderr,
)
logger = logging.getLogger("bincare.worker")


async def _resolve_and_verify_proxy(
    item: dict[str, Any],
    uid: str,
    require_proxy: bool,
    skip_proxy_check: bool,
    stop_event: asyncio.Event,
) -> tuple[ProxyConfig | None, ProxyHealthResult | None]:
    proxy: ProxyConfig | None = None
    provider_cfg = item.get("proxyProvider")
    if isinstance(provider_cfg, dict) and provider_cfg.get("vendor"):
        provider = RotatingProxyProvider(
            vendor=str(provider_cfg["vendor"]).lower(),  # type: ignore[arg-type]
            api_key=str(provider_cfg.get("apiKey") or ""),
            webhook_url=provider_cfg.get("webhookUrl"),
            scheme=str(provider_cfg.get("scheme") or "http"),
            cooldown_sec=float(provider_cfg.get("cooldownSec", 65.0)),
            timeout_sec=float(provider_cfg.get("timeoutSec", 15.0)),
            location_id=provider_cfg.get("locationId"),
            proxy_field=provider_cfg.get("proxyField"),
        )
        proxy = await provider.acquire(uid, stop_event=stop_event)
    else:
        proxy_raw = item.get("proxy")
        if isinstance(proxy_raw, str) and proxy_raw.strip():
            proxy = parse_proxy_string(proxy_raw)
        elif isinstance(proxy_raw, dict) and proxy_raw.get("server"):
            proxy = ProxyConfig(
                server=str(proxy_raw["server"]),
                username=proxy_raw.get("username") or None,
                password=proxy_raw.get("password") or None,
            )

    if skip_proxy_check:
        if require_proxy and proxy is None:
            raise ProxyUnavailableError(f"[{uid}] [PROXY] Bắt buộc phải có Proxy nhưng tài khoản chưa gắn Proxy")
        return proxy, None

    health = await ensure_proxy_alive(
        proxy=proxy,
        require_proxy=require_proxy,
        timeout_sec=float(item.get("proxyTimeoutSec", 12.0)),
        endpoints=item.get("proxyCheckEndpoints"),
        uid=uid,
    )
    return proxy, health


def _build_mail_client(item: dict[str, Any], uid: str) -> BaseMailOtpClient | None:
    cfg = item.get("mailOtp")
    if not isinstance(cfg, dict):
        return None
    provider = str(cfg.get("provider") or "").strip().lower()
    if provider == "oauth2_graph":
        return MicrosoftGraphOAuth2MailClient(
            client_id=str(cfg.get("clientId") or ""),
            refresh_token=str(cfg.get("refreshToken") or ""),
            client_secret=cfg.get("clientSecret"),
            uid=uid,
        )
    if provider == "webmail":
        return WebmailApiOtpClient(
            endpoint_url=str(cfg.get("endpointUrl") or ""),
            email_address=str(cfg.get("email") or item.get("email") or ""),
            api_key=cfg.get("apiKey"),
            uid=uid,
        )
    if provider == "imap":
        return ImapMailOtpClient(
            host=str(cfg.get("host") or "outlook.office365.com"),
            username=str(cfg.get("username") or item.get("email") or ""),
            password=str(cfg.get("password") or ""),
            port=int(cfg.get("port", 993)),
            uid=uid,
        )
    return None


async def execute_single_account(
    engine: CamoufoxEngine,
    item: dict[str, Any],
    default_url: str,
    default_scrolls: int,
    headless: bool,
    stop_event: asyncio.Event,
    debug_root: Path | None = None,
    require_proxy: bool = False,
    skip_proxy_check: bool = False,
    backups_dir: Path | None = None,
) -> dict[str, Any]:
    uid = str(item["uid"])
    mode = str(item.get("mode") or "session").strip().lower()

    try:
        proxy, proxy_health = await _resolve_and_verify_proxy(
            item=item,
            uid=uid,
            require_proxy=bool(item.get("requireProxy", require_proxy)),
            skip_proxy_check=bool(item.get("skipProxyCheck", skip_proxy_check)),
            stop_event=stop_event,
        )
        account = AccountConfig(
            uid=uid,
            proxy=proxy,
            raw_cookie=item.get("rawCookie"),
            cookies=item.get("cookies") or [],
            two_fa_secret=item.get("twoFaSecret"),
            email=item.get("email"),
            fb_password=item.get("fbPassword") or item.get("password"),
        )

        window_bounds = item.get("windowBounds") if isinstance(item.get("windowBounds"), dict) else None
        async with engine.open_context(account, headless=headless, window_bounds=window_bounds) as context:
            page = context.pages[0] if context.pages else await context.new_page()
            fb_page = SafeFBPage(
                page=page,
                uid=uid,
                seed=deterministic_seed(uid),
                stop_event=stop_event,
                debug_root=debug_root,
            )

            # Chế độ 1: State-Machine đăng nhập đầy đủ
            if mode == "login":
                res = await login_state_machine(
                    fb_page=fb_page,
                    account=account,
                    max_steps=int(item.get("maxSteps", 12)),
                    timeout_sec=float(item.get("timeoutSec", 120.0)),
                    manual_captcha=bool(item.get("manualCaptcha", False)),
                    manual_captcha_timeout_sec=float(item.get("manualCaptchaTimeoutSec", 120.0)),
                    headless=headless,
                )
                backup_path: str | None = None
                if res.ok and res.status == AccountSessionStatus.LIVE and backups_dir is not None:
                    snap = await capture_live_backup(fb_page, uid=uid, email=account.email)
                    backup_path = str(save_backup_snapshot(snap, backups_dir))
                out_payload = {
                    "ok": res.ok,
                    "uid": res.uid,
                    "status": res.status.value,
                    "url": res.url,
                    "cookies": res.cookies,
                    "proxyHealth": proxy_health.to_dict() if proxy_health else None,
                    "backupPath": backup_path,
                    "message": res.message,
                    "error": res.error,
                    "debugDir": res.debug_dir,
                }
                # Giữ mở cửa sổ Camoufox khi đăng nhập LIVE (keepOpen) hoặc khi đăng nhập thất bại (keepOpenOnFail)
                should_keep_open = not headless and (
                    (res.ok and res.status == AccountSessionStatus.LIVE and bool(item.get("keepOpen")))
                    or (not res.ok and bool(item.get("keepOpenOnFail")))
                )
                if should_keep_open:
                    print(json.dumps(out_payload, ensure_ascii=False), flush=True)
                    reason = "LIVE" if res.ok else f"thất bại ({res.status.value})"
                    logger.info(
                        "[%s] [WORKER] Đăng nhập %s — giữ mở cửa sổ Camoufox cho đến khi người dùng đóng",
                        uid,
                        reason,
                    )
                    while not stop_event.is_set():
                        try:
                            if not context.pages or all(p.is_closed() for p in context.pages):
                                break
                        except Exception:
                            break
                        await asyncio.sleep(0.5)
                    return {**out_payload, "_alreadyPrinted": True}
                return out_payload

            # Chế độ 1b: Khôi phục Checkpoint 956 / 282 (tự đăng nhập nếu phiên đang LOGGED_OUT)
            if mode in ("recover_956", "recover_282"):
                if account.cookies or account.raw_cookie:
                    await inject_cookies(context, raw_cookie=account.raw_cookie, cookies=account.cookies)
                await fb_page.safe_goto(str(item.get("url") or default_url))
                await fb_page.safe_sleep(2.0)

                pre_state = await fb_page.global_guard()
                if pre_state == AccountSessionStatus.LOGGED_OUT:
                    logger.info("[%s] [CP] Trang đang ở màn hình đăng nhập — chạy login_state_machine trước", uid)
                    login_res = await login_state_machine(
                        fb_page=fb_page,
                        account=account,
                        max_steps=int(item.get("maxSteps", 10)),
                        timeout_sec=float(item.get("timeoutSec", 120.0)),
                        manual_captcha=bool(item.get("manualCaptcha", False)),
                        manual_captcha_timeout_sec=float(item.get("manualCaptchaTimeoutSec", 120.0)),
                        headless=headless,
                    )
                    if login_res.ok and login_res.status == AccountSessionStatus.LIVE:
                        return {
                            "ok": True,
                            "uid": uid,
                            "status": AccountSessionStatus.LIVE.value,
                            "url": login_res.url,
                            "cookies": login_res.cookies,
                            "proxyHealth": proxy_health.to_dict() if proxy_health else None,
                            "message": f"Tài khoản {uid} đã đăng nhập LIVE bình thường (không bị checkpoint)",
                        }
                    if login_res.status in (AccountSessionStatus.NEED_CAPTCHA, AccountSessionStatus.LOGGED_OUT):
                        return {
                            "ok": False,
                            "uid": uid,
                            "status": login_res.status.value,
                            "url": login_res.url,
                            "cookies": login_res.cookies,
                            "proxyHealth": proxy_health.to_dict() if proxy_health else None,
                            "error": login_res.error or f"Không qua được bước đăng nhập ({login_res.status.value})",
                            "debugDir": login_res.debug_dir,
                        }
                    # Tự điều chỉnh loại checkpoint theo thực tế sau khi đăng nhập
                    if login_res.status == AccountSessionStatus.CHECKPOINT_956:
                        mode = "recover_956"
                    elif login_res.status == AccountSessionStatus.CHECKPOINT_282:
                        mode = "recover_282"

                if mode == "recover_956":
                    cp_res = await recover_checkpoint_956(
                        fb_page=fb_page,
                        account=account,
                        mail_client=_build_mail_client(item, uid),
                        new_password=item.get("newPassword"),
                        max_steps=int(item.get("maxSteps", 10)),
                        timeout_sec=float(item.get("timeoutSec", 120.0)),
                    )
                else:
                    portrait_dir = Path(item["portraitDir"]) if item.get("portraitDir") else None
                    cp_res = await recover_checkpoint_282(
                        fb_page=fb_page,
                        account=account,
                        portrait_dir=portrait_dir,
                        manual_captcha=bool(item.get("manualCaptcha", False)),
                        manual_captcha_timeout_sec=float(item.get("manualCaptchaTimeoutSec", 120.0)),
                        headless=headless,
                        max_steps=int(item.get("maxSteps", 8)),
                        timeout_sec=float(item.get("timeoutSec", 120.0)),
                    )
                return {
                    "ok": cp_res.ok,
                    "uid": cp_res.uid,
                    "status": cp_res.status.value,
                    "url": cp_res.url,
                    "newPassword": cp_res.new_password,
                    "cookies": cp_res.cookies,
                    "proxyHealth": proxy_health.to_dict() if proxy_health else None,
                    "message": cp_res.message,
                    "error": cp_res.error,
                    "debugDir": cp_res.debug_dir,
                }

            # Chế độ 1c: Quét UID từ bài viết hoặc nhóm
            if mode == "scan_uid":
                if account.cookies or account.raw_cookie:
                    await inject_cookies(context, raw_cookie=account.raw_cookie, cookies=account.cookies)
                scan_url = str(item.get("targetUrl") or item.get("url") or default_url)
                uids = await scan_uids_from_page(
                    fb_page=fb_page,
                    target_url=scan_url,
                    max_scrolls=int(item.get("maxScrolls", 3)),
                    max_uids=int(item.get("maxUids", 100)),
                )
                return {
                    "ok": True,
                    "uid": uid,
                    "status": (await fb_page.detect_health()).value,
                    "url": page.url,
                    "scannedUids": uids,
                    "proxyHealth": proxy_health.to_dict() if proxy_health else None,
                    "message": f"Đã quét {len(uids)} UID từ {scan_url}",
                }

            # Chế độ 2 & 3: "session" (tương thích ngược), "actions", hoặc "scenario" (Warm-up + Rate Limiter)
            if account.cookies or account.raw_cookie:
                added = await inject_cookies(context, raw_cookie=account.raw_cookie, cookies=account.cookies)
                logger.info("[%s] [WORKER] Đã nạp %d cookie vào phiên Camoufox", uid, added)

            target_url = str(item.get("url") or default_url)
            await fb_page.safe_goto(target_url)
            await fb_page.safe_sleep(fb_page.rng.uniform(2.2, 3.4))

            status = await fb_page.global_guard()
            logger.info("[%s] [WORKER] Trạng thái phiên: %s (%s)", uid, status.value, page.url)

            action_outcomes: list[dict[str, Any]] = []
            if status == AccountSessionStatus.LIVE:
                actions = item.get("actions")
                if mode == "scenario" and isinstance(actions, list) and actions:
                    stage = (
                        WarmupStage(int(item["warmupStage"]))
                        if item.get("warmupStage")
                        else determine_warmup_stage(int(item.get("ageDays", 10)))
                    )
                    rl_path = Path(item["rateLimitsFile"]) if item.get("rateLimitsFile") else None
                    limiter = AccountRateLimiter(state_file=rl_path)
                    ai_cfg = item.get("aiComment")
                    comment_gen = (
                        OpenAICompatibleCommentGenerator(
                            api_key=str(ai_cfg.get("apiKey") or ""),
                            base_url=str(ai_cfg.get("baseUrl") or "https://api.openai.com/v1"),
                            model=str(ai_cfg.get("model") or "gpt-4o-mini"),
                            uid=uid,
                        )
                        if isinstance(ai_cfg, dict) and ai_cfg.get("apiKey")
                        else SpintaxCommentGenerator()
                    )
                    outcomes = await run_managed_scenario(
                        fb_page=fb_page,
                        uid=uid,
                        stage=stage,
                        actions=actions,
                        rate_limiter=limiter,
                        comment_generator=comment_gen,
                        shuffle=bool(item.get("shuffle", True)),
                    )
                    action_outcomes = [
                        {"action": o.action, "ok": o.ok, "status": o.status.value, "detail": o.detail}
                        for o in outcomes
                    ]
                    if outcomes:
                        status = outcomes[-1].status
                elif isinstance(actions, list) and actions:
                    outcomes = await run_action_sequence(fb_page, actions)
                    action_outcomes = [
                        {
                            "action": o.action,
                            "ok": o.ok,
                            "status": o.status.value,
                            "detail": o.detail,
                        }
                        for o in outcomes
                    ]
                    if outcomes:
                        status = outcomes[-1].status
                else:
                    scrolls = int(item.get("scrollCount", default_scrolls))
                    if scrolls > 0:
                        await fb_page.human_scroll(steps=scrolls)
                        status = await fb_page.global_guard()

            fb_cookies = await extract_fb_cookies(context)
            backup_path_sess: str | None = None
            if status == AccountSessionStatus.LIVE and backups_dir is not None:
                snap = await capture_live_backup(fb_page, uid=uid, email=account.email)
                backup_path_sess = str(save_backup_snapshot(snap, backups_dir))
            return {
                "ok": True,
                "uid": uid,
                "status": status.value,
                "url": page.url,
                "cookies": fb_cookies,
                "proxyHealth": proxy_health.to_dict() if proxy_health else None,
                "backupPath": backup_path_sess,
                "actions": action_outcomes,
                "message": f"Hoàn tất phiên Camoufox cho UID {uid} ({status.value})",
            }
    except ProxyUnavailableError as err:
        logger.error("[%s] [PROXY] %s", uid, err)
        return {"ok": False, "uid": uid, "status": AccountSessionStatus.UNKNOWN.value, "error": str(err)}
    except (BrowserClosedError, StopRequestedError) as err:
        logger.warning("[%s] [WORKER] %s", uid, err)
        return {"ok": False, "uid": uid, "status": AccountSessionStatus.UNKNOWN.value, "error": str(err)}
    except asyncio.CancelledError:
        logger.warning("[%s] [WORKER] Phiên Camoufox bị hủy theo yêu cầu dừng", uid)
        return {"ok": False, "uid": uid, "status": AccountSessionStatus.UNKNOWN.value, "error": "Đã dừng phiên theo yêu cầu"}
    except Exception as err:
        logger.error("[%s] [WORKER] Lỗi phiên Camoufox: %s", uid, err)
        return {"ok": False, "uid": uid, "status": AccountSessionStatus.UNKNOWN.value, "error": str(err)}


async def main() -> None:
    raw = sys.stdin.read().strip()
    if not raw:
        print(json.dumps({"ok": False, "error": "Thiếu dữ liệu đầu vào JSON"}), flush=True)
        sys.exit(1)

    payload = json.loads(raw)
    profiles_dir = Path(payload["profilesDir"])
    max_concurrent = int(payload.get("maxConcurrent", 5))
    headless = bool(payload.get("headless", False))
    default_url = str(payload.get("url") or "https://www.facebook.com/")
    default_scrolls = int(payload.get("scrollCount", 3))
    debug_root = Path(payload["debugDir"]) if payload.get("debugDir") else None
    backups_dir = Path(payload["backupsDir"]) if payload.get("backupsDir") else None
    require_proxy = bool(payload.get("requireProxy", False))
    skip_proxy_check = bool(payload.get("skipProxyCheck", False))

    engine = CamoufoxEngine(
        profiles_dir=profiles_dir,
        max_concurrent=max_concurrent,
        headless=headless,
    )

    loop = asyncio.get_running_loop()
    stop_event = asyncio.Event()
    tasks: list[asyncio.Task[dict[str, Any]]] = []

    def _cancel_all() -> None:
        stop_event.set()
        for t in tasks:
            if not t.done():
                t.cancel()

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, _cancel_all)
        except NotImplementedError:
            pass  # Windows event loop không hỗ trợ add_signal_handler

    # Hỗ trợ cả payload 1 tài khoản (uid) lẫn danh sách tài khoản (accounts)
    if isinstance(payload.get("accounts"), list):
        tasks = [
            asyncio.create_task(
                execute_single_account(
                    engine,
                    item,
                    default_url,
                    default_scrolls,
                    headless,
                    stop_event,
                    debug_root,
                    require_proxy,
                    skip_proxy_check,
                    backups_dir,
                )
            )
            for item in payload["accounts"]
        ]
        results = await asyncio.gather(*tasks)
        print(json.dumps({"ok": all(r.get("ok") for r in results), "results": results}, ensure_ascii=False), flush=True)
    else:
        task = asyncio.create_task(
            execute_single_account(
                engine,
                payload,
                default_url,
                default_scrolls,
                headless,
                stop_event,
                debug_root,
                require_proxy,
                skip_proxy_check,
                backups_dir,
            )
        )
        tasks.append(task)
        result = await task
        if not result.get("_alreadyPrinted"):
            print(json.dumps(result, ensure_ascii=False), flush=True)
        if not result.get("ok"):
            sys.exit(1)


if __name__ == "__main__":
    asyncio.run(main())
