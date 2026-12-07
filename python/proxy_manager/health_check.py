"""
Pre-flight Proxy Health Check (`fb-proxy-ip-manager`):
- Chạy qua httpx.AsyncClient trước khi mở trình duyệt (hỗ trợ HTTP & SOCKS5)
- Đo độ trễ thực tế, lấy IP đầu ra, mã quốc gia (countryCode) và múi giờ (timezone)
- Fail-Closed: nếu proxy chết / sai auth (407) / timeout -> chặn mở trình duyệt, không rò rỉ IP thật
"""

from __future__ import annotations

import logging
import time
from typing import Any, Sequence

import httpx

from browser_engine.base import ProxyConfig
from .base import ProxyHealthResult, ProxyUnavailableError, format_proxy_url

logger = logging.getLogger("bincare.proxy_health")

DEFAULT_GEOIP_ENDPOINTS: tuple[str, ...] = (
    "http://ip-api.com/json/?fields=status,message,query,countryCode,timezone",
    "https://ipwho.is/",
    "https://api.ipify.org?format=json",
)


def _extract_geo_fields(data: dict[str, Any]) -> tuple[str | None, str | None, str | None]:
    """Chuẩn hóa trường IP / quốc gia / múi giờ từ nhiều dịch vụ GeoIP khác nhau."""
    exit_ip = (
        data.get("query")
        or data.get("ip")
        or data.get("exit_ip")
        or data.get("origin")
    )
    country = (
        data.get("countryCode")
        or data.get("country_code")
        or data.get("country")
    )
    tz_raw = data.get("timezone")
    if isinstance(tz_raw, dict):
        timezone = tz_raw.get("id") or tz_raw.get("name")
    else:
        timezone = tz_raw

    return (
        str(exit_ip).strip() if exit_ip else None,
        str(country).strip().upper() if country else None,
        str(timezone).strip() if timezone else None,
    )


async def check_proxy_health(
    proxy: ProxyConfig,
    timeout_sec: float = 12.0,
    endpoints: Sequence[str] | None = None,
    uid: str = "-",
) -> ProxyHealthResult:
    """
    Kiểm tra proxy sống + lấy GeoIP thực tế qua chính proxy đó.
    Không bao giờ fallback sang kết nối trực tiếp của máy chủ.
    """
    try:
        proxy_url = format_proxy_url(proxy)
    except ValueError as err:
        logger.error("[%s] [PROXY] Cấu hình proxy không hợp lệ: %s", uid, err)
        return ProxyHealthResult(ok=False, proxy=proxy, error=str(err))

    targets = list(endpoints) if endpoints else list(DEFAULT_GEOIP_ENDPOINTS)
    last_error = "Không thể kết nối qua proxy"

    try:
        async with httpx.AsyncClient(
            proxy=proxy_url,
            timeout=httpx.Timeout(timeout_sec, connect=min(timeout_sec, 8.0)),
            follow_redirects=True,
            trust_env=False,  # Tuyệt đối không đọc HTTP_PROXY/HTTPS_PROXY từ môi trường máy chủ
        ) as client:
            for url in targets:
                started = time.monotonic()
                try:
                    resp = await client.get(url)
                    latency_ms = (time.monotonic() - started) * 1000.0

                    if resp.status_code == 407:
                        err_msg = "Proxy yêu cầu xác thực hoặc sai tài khoản/mật khẩu (HTTP 407)"
                        logger.error("[%s] [PROXY] %s", uid, err_msg)
                        return ProxyHealthResult(ok=False, proxy=proxy, latency_ms=latency_ms, error=err_msg)

                    if resp.status_code >= 400:
                        last_error = f"Endpoint {url} trả về HTTP {resp.status_code}"
                        continue

                    data = resp.json()
                    if not isinstance(data, dict):
                        last_error = f"Phản hồi GeoIP không phải JSON object từ {url}"
                        continue

                    if data.get("status") == "fail" or data.get("success") is False:
                        last_error = str(data.get("message") or f"GeoIP báo lỗi từ {url}")
                        continue

                    exit_ip, country_code, timezone = _extract_geo_fields(data)
                    if not exit_ip:
                        last_error = f"Không đọc được exit_ip từ {url}"
                        continue

                    logger.info(
                        "[%s] [PROXY] Pre-flight OK | IP=%s | Country=%s | TZ=%s | %.0fms",
                        uid,
                        exit_ip,
                        country_code or "?",
                        timezone or "?",
                        latency_ms,
                    )
                    return ProxyHealthResult(
                        ok=True,
                        proxy=proxy,
                        latency_ms=latency_ms,
                        exit_ip=exit_ip,
                        country_code=country_code,
                        timezone=timezone,
                    )
                except httpx.ProxyError as err:
                    msg = str(err)
                    if "407" in msg:
                        err_msg = "Proxy từ chối xác thực (407 Proxy Authentication Required)"
                        logger.error("[%s] [PROXY] %s", uid, err_msg)
                        return ProxyHealthResult(ok=False, proxy=proxy, error=err_msg)
                    last_error = f"Lỗi kết nối proxy: {err}"
                except httpx.TimeoutException:
                    last_error = f"Proxy timeout sau {timeout_sec:.0f}s"
                except Exception as err:
                    last_error = f"Lỗi kiểm tra proxy ({url}): {err}"
    except Exception as err:
        last_error = f"Không khởi tạo được client proxy: {err}"

    logger.error("[%s] [PROXY] Pre-flight THẤT BẠI (chặn mở trình duyệt): %s", uid, last_error)
    return ProxyHealthResult(ok=False, proxy=proxy, error=last_error)


async def ensure_proxy_alive(
    proxy: ProxyConfig | None,
    require_proxy: bool = False,
    timeout_sec: float = 12.0,
    endpoints: Sequence[str] | None = None,
    uid: str = "-",
) -> ProxyHealthResult | None:
    """
    Cổng kiểm tra Fail-Closed trước khi khởi chạy CamoufoxEngine.
    - Nếu `require_proxy=True` mà `proxy=None` -> ném ProxyUnavailableError.
    - Nếu có `proxy` mà pre-flight fail -> ném ProxyUnavailableError.
    """
    if proxy is None:
        if require_proxy:
            raise ProxyUnavailableError(
                f"[{uid}] [PROXY] Chế độ bắt buộc Proxy đang bật nhưng tài khoản chưa được gắn Proxy"
            )
        return None

    health = await check_proxy_health(proxy, timeout_sec=timeout_sec, endpoints=endpoints, uid=uid)
    if not health.ok:
        raise ProxyUnavailableError(f"[{uid}] [PROXY] Proxy không khả dụng: {health.error}")
    return health
