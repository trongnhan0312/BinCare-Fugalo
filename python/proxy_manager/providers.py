"""
Các Proxy Provider chuẩn hóa theo `fb-proxy-ip-manager`:
- StaticProxyProvider: gắn cố định 1:1 theo UID (HTTP/SOCKS5)
- RotatingProxyProvider: adapter cho TMProxy, Tinsoft, XProxy, WWProxy và Custom Webhook,
  có hàng đợi xoay IP theo API key (`asyncio.Lock`) + cooldown an toàn tránh đè IP lẫn nhau.
"""

from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass
from typing import Any, Literal

import httpx

from browser_engine.base import ProxyConfig, StopRequestedError
from .base import BaseProxyProvider, ProxyUnavailableError, parse_proxy_string

logger = logging.getLogger("bincare.proxy_provider")

RotatingVendor = Literal["tmproxy", "tinsoft", "xproxy", "wwproxy", "custom"]


async def _sleep_with_stop(seconds: float, stop_event: asyncio.Event | None, uid: str) -> None:
    deadline = time.monotonic() + max(0.0, seconds)
    while time.monotonic() < deadline:
        if stop_event is not None and stop_event.is_set():
            raise StopRequestedError(f"[{uid}] [PROXY] Đã dừng chờ xoay IP theo yêu cầu")
        await asyncio.sleep(min(0.25, max(0.05, deadline - time.monotonic())))


class StaticProxyProvider(BaseProxyProvider):
    """Quản lý Proxy tĩnh gắn cố định 1:1 theo UID."""

    def __init__(
        self,
        mapping: dict[str, ProxyConfig | str] | None = None,
        fallback_proxy: ProxyConfig | str | None = None,
    ) -> None:
        self._mapping: dict[str, ProxyConfig] = {}
        for uid, val in (mapping or {}).items():
            self._mapping[str(uid)] = val if isinstance(val, ProxyConfig) else parse_proxy_string(val)
        self._fallback = (
            fallback_proxy
            if isinstance(fallback_proxy, ProxyConfig) or fallback_proxy is None
            else parse_proxy_string(fallback_proxy)
        )

    def bind(self, uid: str, proxy: ProxyConfig | str) -> None:
        self._mapping[str(uid)] = proxy if isinstance(proxy, ProxyConfig) else parse_proxy_string(proxy)

    async def acquire(
        self,
        uid: str,
        stop_event: asyncio.Event | None = None,
    ) -> ProxyConfig:
        if stop_event is not None and stop_event.is_set():
            raise StopRequestedError(f"[{uid}] [PROXY] Đã dừng lấy proxy tĩnh theo yêu cầu")
        found = self._mapping.get(str(uid)) or self._fallback
        if found is None:
            raise ProxyUnavailableError(f"[{uid}] [PROXY] Chưa gắn proxy tĩnh cho UID {uid}")
        return found


@dataclass
class _KeyRotationState:
    lock: asyncio.Lock
    next_rotate_at: float = 0.0
    last_proxy: ProxyConfig | None = None


class RotatingProxyProvider(BaseProxyProvider):
    """
    Adapter xoay IP theo API với hàng đợi theo key (`asyncio.Lock`) + cooldown.
    Hỗ trợ: TMProxy, Tinsoft, XProxy, WWProxy và Custom Webhook URL.
    """

    _key_states: dict[str, _KeyRotationState] = {}

    def __init__(
        self,
        vendor: RotatingVendor,
        api_key: str = "",
        webhook_url: str | None = None,
        scheme: str = "http",
        cooldown_sec: float = 65.0,
        timeout_sec: float = 15.0,
        location_id: int | str | None = None,
        proxy_field: str | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        self.vendor = vendor
        self.api_key = api_key.strip()
        self.webhook_url = webhook_url.strip() if webhook_url else None
        self.scheme = scheme.lower().strip() or "http"
        self.cooldown_sec = max(0.0, cooldown_sec)
        self.timeout_sec = max(3.0, timeout_sec)
        self.location_id = location_id
        self.proxy_field = proxy_field
        self.extra_headers = extra_headers or {}

    @property
    def _state_key(self) -> str:
        return f"{self.vendor}:{self.api_key or self.webhook_url or 'default'}"

    @classmethod
    def _get_state(cls, key: str) -> _KeyRotationState:
        state = cls._key_states.get(key)
        if state is None:
            state = _KeyRotationState(lock=asyncio.Lock())
            cls._key_states[key] = state
        return state

    @classmethod
    def reset_key_states(cls) -> None:
        """Dùng cho unit test để xóa trạng thái cooldown giữa các bài test."""
        cls._key_states.clear()

    def _extract_proxy_from_payload(self, data: Any) -> tuple[ProxyConfig | None, float]:
        """Trích xuất (ProxyConfig, next_wait_sec) từ phản hồi JSON/text của từng nhà cung cấp."""
        if isinstance(data, str):
            text = data.strip()
            if ":" in text:
                return parse_proxy_string(text, default_scheme=self.scheme), 0.0
            return None, 0.0

        if not isinstance(data, dict):
            return None, 0.0

        # Hỗ trợ trường custom do người dùng chỉ định (vd: "data.proxy")
        if self.proxy_field:
            cur: Any = data
            for part in self.proxy_field.split("."):
                cur = cur.get(part) if isinstance(cur, dict) else None
            if isinstance(cur, str) and cur.strip():
                return parse_proxy_string(cur.strip(), default_scheme=self.scheme), 0.0

        inner = data.get("data") if isinstance(data.get("data"), dict) else data
        next_wait = float(
            inner.get("next_request")
            or inner.get("next_change")
            or inner.get("timeout")
            or data.get("next_change")
            or 0.0
        )

        # Các key phổ biến của TMProxy / Tinsoft / WWProxy / XProxy / Custom
        raw_str = (
            inner.get("https")
            or inner.get("http")
            or inner.get("socks5")
            or inner.get("proxy")
            or inner.get("ip_port")
            or data.get("proxy")
        )
        if isinstance(raw_str, str) and raw_str.strip():
            scheme = "socks5" if inner.get("socks5") and raw_str == inner.get("socks5") else self.scheme
            cfg = parse_proxy_string(raw_str.strip(), default_scheme=scheme)
            user = inner.get("username") or data.get("username")
            pwd = inner.get("password") or data.get("password")
            if user and not cfg.username:
                cfg = ProxyConfig(server=cfg.server, username=str(user), password=str(pwd or ""))
            return cfg, next_wait

        host = inner.get("ip") or inner.get("host") or inner.get("ipAddress")
        port = inner.get("port")
        if host and port:
            user = inner.get("username") or data.get("username")
            pwd = inner.get("password") or data.get("password")
            return (
                ProxyConfig(
                    server=f"{self.scheme}://{host}:{int(port)}",
                    username=str(user) if user else None,
                    password=str(pwd) if pwd else None,
                ),
                next_wait,
            )

        return None, next_wait

    async def _request_rotate(self, client: httpx.AsyncClient) -> tuple[ProxyConfig, float]:
        if self.vendor == "tmproxy":
            url = self.webhook_url or "https://tmproxy.com/api/proxy/get-new-proxy"
            payload: dict[str, Any] = {"api_key": self.api_key}
            if self.location_id is not None:
                payload["id_location"] = self.location_id
            resp = await client.post(url, json=payload, headers=self.extra_headers)
            resp.raise_for_status()
            data = resp.json()
            cfg, wait_sec = self._extract_proxy_from_payload(data)
            if cfg:
                return cfg, wait_sec
            raise ProxyUnavailableError(f"TMProxy không trả về proxy hợp lệ: {data.get('message') or data}")

        if self.vendor == "tinsoft":
            url = self.webhook_url or "http://proxy.tinsoftsv.com/api/changeProxy.php"
            params: dict[str, Any] = {"key": self.api_key}
            if self.location_id is not None:
                params["location"] = self.location_id
            resp = await client.get(url, params=params, headers=self.extra_headers)
            resp.raise_for_status()
            data = resp.json()
            cfg, wait_sec = self._extract_proxy_from_payload(data)
            if cfg:
                return cfg, wait_sec
            raise ProxyUnavailableError(f"Tinsoft không trả về proxy hợp lệ: {data.get('description') or data}")

        if self.vendor == "wwproxy":
            url = self.webhook_url or "https://wwproxy.com/api/client/proxy/available"
            params = {"key": self.api_key, "provinceId": self.location_id if self.location_id is not None else -1}
            resp = await client.get(url, params=params, headers=self.extra_headers)
            resp.raise_for_status()
            data = resp.json()
            cfg, wait_sec = self._extract_proxy_from_payload(data)
            if cfg:
                return cfg, wait_sec
            raise ProxyUnavailableError(f"WWProxy không trả về proxy hợp lệ: {data.get('message') or data}")

        if self.vendor in ("xproxy", "custom"):
            if not self.webhook_url:
                raise ProxyUnavailableError(f"Provider '{self.vendor}' bắt buộc phải cung cấp webhook_url")
            params = {"key": self.api_key} if self.api_key else None
            resp = await client.get(self.webhook_url, params=params, headers=self.extra_headers)
            resp.raise_for_status()
            ctype = resp.headers.get("content-type", "").lower()
            data = resp.json() if "json" in ctype else resp.text
            cfg, wait_sec = self._extract_proxy_from_payload(data)
            if cfg:
                return cfg, wait_sec
            raise ProxyUnavailableError(f"Webhook '{self.vendor}' không trả về proxy hợp lệ")

        raise ProxyUnavailableError(f"Không hỗ trợ nhà cung cấp proxy xoay: {self.vendor}")

    async def acquire(
        self,
        uid: str,
        stop_event: asyncio.Event | None = None,
    ) -> ProxyConfig:
        state = self._get_state(self._state_key)
        async with state.lock:
            now = time.monotonic()
            if state.next_rotate_at > now:
                wait_for = state.next_rotate_at - now
                logger.info(
                    "[%s] [PROXY] Key xoay (%s) đang trong cooldown, đợi %.1fs...",
                    uid,
                    self.vendor,
                    wait_for,
                )
                await _sleep_with_stop(wait_for, stop_event, uid)

            try:
                async with httpx.AsyncClient(
                    timeout=self.timeout_sec,
                    follow_redirects=True,
                    trust_env=False,
                ) as client:
                    proxy_cfg, provider_wait = await self._request_rotate(client)
            except (ProxyUnavailableError, StopRequestedError):
                raise
            except Exception as err:
                raise ProxyUnavailableError(f"[{uid}] [PROXY] Lỗi gọi API xoay {self.vendor}: {err}") from err

            cooldown = max(self.cooldown_sec, provider_wait)
            state.next_rotate_at = time.monotonic() + cooldown
            state.last_proxy = proxy_cfg
            logger.info(
                "[%s] [PROXY] Đã xoay IP thành công (%s): %s (cooldown=%.1fs)",
                uid,
                self.vendor,
                proxy_cfg.server,
                cooldown,
            )
            return proxy_cfg
