"""Triển khai CamoufoxEngine kế thừa BaseBrowserEngine (Async + Cố định Fingerprint + GeoIP + Semaphore)."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import platform
import re
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator

from camoufox.async_api import AsyncCamoufox
from camoufox.fingerprints import Screen
from camoufox.utils import launch_options
from playwright.async_api import BrowserContext

from .base import AccountConfig, BaseBrowserEngine, ProxyConfig

logger = logging.getLogger("bincare.camoufox")

# Các khóa CAMOU_CONFIG liên quan tới GeoIP / WebRTC / Mạng được phép cập nhật khi đổi Proxy mới
_NETWORK_GEO_KEYS = (
    "geolocation:",
    "timezone",
    "locale:",
    "webrtc:",
)


def detect_host_os() -> str:
    """Tự nhận diện hệ điều hành máy chạy thật để khớp với Camoufox (tránh bật canvas noise)."""
    sys_name = platform.system().lower()
    if sys_name == "windows":
        return "windows"
    if sys_name == "darwin":
        return "macos"
    return "linux"


def safe_uid_key(uid: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]", "_", uid.strip())
    return cleaned or "default"


def deterministic_seed(uid: str) -> int:
    """Sinh seed số nguyên ổn định theo từng UID cho humanize (nhất quán nhịp chuột/phím)."""
    digits = "".join(ch for ch in uid if ch.isdigit())
    if len(digits) >= 4:
        val = int(digits[-6:])
        if val > 0:
            return val
    digest = hashlib.sha256(uid.encode("utf-8")).digest()
    return (int.from_bytes(digest[:4], "big") % 999_999) or 1337


def _merge_camou_config_json(
    saved_env: dict[str, str],
    fresh_env: dict[str, str],
    proxy_changed: bool,
) -> dict[str, str]:
    """
    Hợp nhất các biến CAMOU_CONFIG_* đã lưu với môi trường hiện tại.
    - Luôn giữ nguyên phần vân tay phần cứng gốc (GPU, Canvas, WebGL, Screen, Audio, Navigator...).
    - Nếu tài khoản đổi Proxy mới, chỉ cập nhật các trường GeoIP/Timezone/Locale/WebRTC từ fresh_env.
    """
    merged = dict(os.environ)
    for k, v in saved_env.items():
        if k.startswith("CAMOU_"):
            merged[k] = v

    if not proxy_changed:
        return merged

    # Tái lắp chuỗi CAMOU_CONFIG_1, CAMOU_CONFIG_2... của cả bản cũ và bản mới để chỉ vá trường mạng/GeoIP
    def _decode_camou_cfg(env_map: dict[str, str]) -> dict[str, Any]:
        chunks = sorted(
            ((int(k.split("_")[-1]), v) for k, v in env_map.items() if re.fullmatch(r"CAMOU_CONFIG_\d+", k)),
            key=lambda x: x[0],
        )
        if not chunks:
            return {}
        raw = "".join(v for _, v in chunks)
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else {}
        except Exception:
            return {}

    old_cfg = _decode_camou_cfg(saved_env)
    new_cfg = _decode_camou_cfg(fresh_env)
    if old_cfg and new_cfg:
        for key, val in new_cfg.items():
            if any(key.startswith(prefix) for prefix in _NETWORK_GEO_KEYS):
                old_cfg[key] = val
        # Xóa các chunk cũ trước khi ghi lại chuỗi đã vá GeoIP
        for k in [k for k in merged if re.fullmatch(r"CAMOU_CONFIG_\d+", k)]:
            del merged[k]
        encoded = json.dumps(old_cfg, separators=(",", ":"))
        chunk_size = 2047 if platform.system().lower() == "windows" else 32767
        for idx in range(0, len(encoded), chunk_size):
            merged[f"CAMOU_CONFIG_{(idx // chunk_size) + 1}"] = encoded[idx : idx + chunk_size]

    return merged


def _apply_camou_window_bounds(env: dict[str, Any], window_bounds: dict[str, int]) -> dict[str, Any]:
    """
    Cập nhật tạm thời `window.outerWidth`, `window.outerHeight`, `window.screenX`, `window.screenY`
    trong bản sao `CAMOU_CONFIG_*` lúc chạy (KHÔNG sửa fingerprint.json trên đĩa) để Camoufox
    mở đúng kích thước 1/3 màn hình và đúng tọa độ cột 1/2/3 mà vẫn giữ nguyên vân tay phần cứng.
    """
    camou_keys = sorted(k for k in env if k.startswith("CAMOU_CONFIG_"))
    if not camou_keys:
        return env
    raw = "".join(str(env[k]) for k in camou_keys)
    try:
        cfg = json.loads(raw)
    except Exception:
        return env
    if not isinstance(cfg, dict):
        return env

    x = max(0, int(window_bounds.get("x", 0)))
    y = max(0, int(window_bounds.get("y", 0)))
    w = max(300, int(window_bounds.get("width", 500)))
    h = max(240, int(window_bounds.get("height", 800)))

    cfg["window.outerWidth"] = w
    cfg["window.outerHeight"] = h
    cfg["window.innerWidth"] = w
    cfg["window.innerHeight"] = max(200, h - 85)
    cfg["window.screenX"] = x
    cfg["window.screenY"] = y

    encoded = json.dumps(cfg, separators=(",", ":"))
    out_env = {k: v for k, v in env.items() if not k.startswith("CAMOU_CONFIG_")}
    chunk_size = 2048
    for idx in range(0, len(encoded), chunk_size):
        out_env[f"CAMOU_CONFIG_{idx // chunk_size + 1}"] = encoded[idx : idx + chunk_size]
    return out_env


def _apply_xulstore_window_bounds(browser_data_dir: Path, window_bounds: dict[str, int]) -> None:
    """
    Ghi trực tiếp vị trí & kích thước cửa sổ (`screenX`, `screenY`, `width`, `height`, `sizemode="normal"`)
    vào `xulstore.json` của Firefox/Camoufox trước khi khởi chạy.
    Hoạt động ổn định trên cả macOS, Windows và Linux mà không cần quyền Accessibility.
    """
    xul_file = browser_data_dir / "xulstore.json"
    data: dict[str, Any] = {}
    if xul_file.exists():
        try:
            loaded = json.loads(xul_file.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                data = loaded
        except Exception:
            data = {}

    browser_xhtml = data.setdefault("chrome://browser/content/browser.xhtml", {})
    if not isinstance(browser_xhtml, dict):
        browser_xhtml = {}
        data["chrome://browser/content/browser.xhtml"] = browser_xhtml

    main_win = browser_xhtml.setdefault("main-window", {})
    if not isinstance(main_win, dict):
        main_win = {}
        browser_xhtml["main-window"] = main_win

    main_win["screenX"] = str(max(0, int(window_bounds.get("x", 0))))
    main_win["screenY"] = str(max(0, int(window_bounds.get("y", 0))))
    main_win["width"] = str(max(300, int(window_bounds.get("width", 500))))
    main_win["height"] = str(max(240, int(window_bounds.get("height", 800))))
    main_win["sizemode"] = "normal"

    browser_data_dir.mkdir(parents=True, exist_ok=True)
    xul_file.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


class CamoufoxEngine(BaseBrowserEngine):
    """Engine trình duyệt Camoufox (Playwright Async) hỗ trợ cô lập profile, cố định vân tay & GeoIP."""

    def __init__(
        self,
        profiles_dir: Path,
        max_concurrent: int = 5,
        headless: bool = False,
        host_os: str | None = None,
    ) -> None:
        super().__init__(profiles_dir=profiles_dir, max_concurrent=max_concurrent, headless=headless)
        self.host_os = host_os or detect_host_os()
        self._semaphore = asyncio.Semaphore(self.max_concurrent)

    def get_profile_dir(self, uid: str) -> Path:
        return self.profiles_dir / safe_uid_key(uid)

    def get_browser_data_dir(self, uid: str) -> Path:
        return self.get_profile_dir(uid) / "browser_data"

    def get_fingerprint_file(self, uid: str) -> Path:
        return self.get_profile_dir(uid) / "fingerprint.json"

    def get_or_create_profile_options(
        self,
        uid: str,
        proxy: ProxyConfig | None = None,
        headless: bool | None = None,
    ) -> tuple[dict[str, Any], bool]:
        """
        Sinh mới (lần đầu) hoặc nạp lại (lần sau) cấu hình launch_options cố định cho từng UID.
        Trả về `(opts, reused_fingerprint)`.
        """
        browser_data_dir = self.get_browser_data_dir(uid)
        fp_file = self.get_fingerprint_file(uid)
        browser_data_dir.mkdir(parents=True, exist_ok=True)

        use_headless = self.headless if headless is None else headless
        effective_headless: bool | str = "virtual" if (use_headless is True and self.host_os == "linux") else use_headless
        proxy_dict = proxy.to_playwright_dict() if proxy else None
        proxy_server = proxy.server if proxy else None

        # Khớp giới hạn màn hình thực tế theo OS (macOS trong fpgen thường >= 1440x900)
        screen_constraint = (
            Screen(max_width=1680, max_height=1050)
            if self.host_os == "macos"
            else Screen(max_width=1366, max_height=768)
        )

        # Luôn gọi launch_options tươi để có executable_path mới nhất và thông số GeoIP khi có proxy
        try:
            base_opts: dict[str, Any] = launch_options(
                os=self.host_os,
                screen=screen_constraint,
                proxy=proxy_dict,
                geoip=bool(proxy_dict),
                headless=effective_headless,
                humanize=True,
                i_know_what_im_doing=True,
            )
        except Exception:
            # Dự phòng: nếu ràng buộc màn hình quá hẹp với model fpgen hiện tại, để fpgen tự chọn độ phân giải hợp lệ
            base_opts = launch_options(
                os=self.host_os,
                proxy=proxy_dict,
                geoip=bool(proxy_dict),
                headless=effective_headless,
                humanize=True,
                i_know_what_im_doing=True,
            )

        saved_data: dict[str, Any] = {}
        if fp_file.exists():
            try:
                saved_data = json.loads(fp_file.read_text(encoding="utf-8"))
            except Exception as err:
                logger.warning("[%s] Không đọc được fingerprint.json cũ (%s) — sẽ tạo mới", uid, err)
                saved_data = {}

        if saved_data.get("camou_env"):
            saved_proxy = saved_data.get("last_proxy_server")
            proxy_changed = bool(proxy_server and saved_proxy and proxy_server != saved_proxy)
            fresh_env = base_opts.get("env", {})
            base_opts["env"] = _merge_camou_config_json(
                saved_env=saved_data["camou_env"],
                fresh_env=fresh_env,
                proxy_changed=proxy_changed,
            )
            if "firefox_user_prefs" in saved_data and isinstance(saved_data["firefox_user_prefs"], dict):
                base_opts["firefox_user_prefs"] = saved_data["firefox_user_prefs"]
            if proxy_changed:
                saved_data["last_proxy_server"] = proxy_server
                fp_file.write_text(json.dumps(saved_data, indent=2, ensure_ascii=False), encoding="utf-8")
                logger.info("[%s] Đổi Proxy mới (%s) — đã cập nhật GeoIP, giữ nguyên vân tay phần cứng gốc", uid, proxy_server)
            reused = True
        else:
            camou_env = {
                k: v for k, v in base_opts.get("env", {}).items() if k.startswith("CAMOU_")
            }
            saved_data.update(
                {
                    "uid": uid,
                    "os": self.host_os,
                    "seed": deterministic_seed(uid),
                    "last_proxy_server": proxy_server,
                    "camou_env": camou_env,
                    "firefox_user_prefs": base_opts.get("firefox_user_prefs", {}),
                }
            )
            fp_file.write_text(json.dumps(saved_data, indent=2, ensure_ascii=False), encoding="utf-8")
            reused = False

        base_opts["user_data_dir"] = str(browser_data_dir.resolve())
        return base_opts, reused

    @asynccontextmanager
    async def open_context(
        self,
        account: AccountConfig,
        headless: bool | None = None,
        window_bounds: dict[str, int] | None = None,
    ) -> AsyncIterator[BrowserContext]:
        uid = account.uid
        seed = deterministic_seed(uid)
        async with self._semaphore:
            opts, reused = self.get_or_create_profile_options(
                uid=uid,
                proxy=account.proxy,
                headless=headless,
            )
            effective_headless = self.headless if headless is None else headless
            if window_bounds and not effective_headless:
                w = max(300, int(window_bounds.get("width") or 640))
                h = max(240, int(window_bounds.get("height") or 900))
                # Dùng no_viewport=True để nội dung web luôn trải đầy 100% cửa sổ (không còn mảng đen bên phải)
                opts.pop("viewport", None)
                opts["no_viewport"] = True
                # Ghi trực tiếp tọa độ (screenX, screenY, width, height) vào cả xulstore.json lẫn CAMOU_CONFIG_* lúc chạy
                _apply_xulstore_window_bounds(Path(opts["user_data_dir"]), window_bounds)
                if isinstance(opts.get("env"), dict):
                    opts["env"] = _apply_camou_window_bounds(opts["env"], window_bounds)
                args = list(opts.get("args") or [])
                args.extend(["-width", str(w), "-height", str(h)])
                opts["args"] = args
            logger.info(
                "[%s] [CAMOUFOX] Mở Camoufox | os=%s | fp=%s | proxy=%s | geoip=%s | seed=%d",
                uid,
                self.host_os,
                "reused" if reused else "new",
                account.proxy.server if account.proxy else "none",
                "ON" if account.proxy else "OFF",
                seed,
            )
            cm = AsyncCamoufox(
                from_options=opts,
                persistent_context=True,
                humanize={"seed": seed},
            )
            context: BrowserContext | None = None
            try:
                context = await cm.__aenter__()
                yield context
            finally:
                try:
                    await cm.__aexit__(None, None, None)
                except Exception as close_err:
                    logger.warning("[%s] Lỗi khi đóng context Camoufox: %s", uid, close_err)
                    if context is not None:
                        try:
                            await context.close()
                        except Exception:
                            pass
