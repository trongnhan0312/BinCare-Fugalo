"""
Hợp đồng lõi cho tầng Proxy & IP Manager (`fb-proxy-ip-manager`):
- BaseProxyProvider: interface chung cho proxy tĩnh và proxy xoay theo API
- ProxyHealthResult: kết quả Pre-flight Health Check (IP đầu ra, quốc gia, múi giờ, độ trễ)
- ProxyUnavailableError: ngoại lệ fail-closed để chặn mở trình duyệt khi proxy chết
- Tiện ích parse_proxy_string & format_proxy_url (HTTP / SOCKS5 có hoặc không auth)
"""

from __future__ import annotations

import asyncio
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from urllib.parse import quote, urlparse

from browser_engine.base import ProxyConfig


class ProxyUnavailableError(RuntimeError):
    """Ném ra khi proxy chết, lỗi xác thực hoặc không lấy được IP xoay (fail-closed)."""


@dataclass
class ProxyHealthResult:
    ok: bool
    proxy: ProxyConfig | None = None
    latency_ms: float | None = None
    exit_ip: str | None = None
    country_code: str | None = None
    timezone: str | None = None
    error: str | None = None
    checked_at: float = field(default_factory=time.time)

    def to_dict(self) -> dict[str, object]:
        return {
            "ok": self.ok,
            "latencyMs": round(self.latency_ms, 1) if self.latency_ms is not None else None,
            "exitIp": self.exit_ip,
            "countryCode": self.country_code,
            "timezone": self.timezone,
            "error": self.error,
        }


def parse_proxy_string(raw: str, default_scheme: str = "http") -> ProxyConfig:
    """
    Chuẩn hóa nhiều định dạng proxy phổ biến thành ProxyConfig:
    - `http://user:pass@host:port` / `socks5://user:pass@host:port`
    - `host:port`
    - `host:port:user:pass`
    """
    text = raw.strip()
    if not text:
        raise ValueError("Chuỗi proxy rỗng")

    if "://" in text:
        parsed = urlparse(text)
        scheme = (parsed.scheme or default_scheme).lower()
        if not parsed.hostname or not parsed.port:
            raise ValueError(f"Proxy thiếu host hoặc port: {text}")
        return ProxyConfig(
            server=f"{scheme}://{parsed.hostname}:{parsed.port}",
            username=parsed.username,
            password=parsed.password,
        )

    parts = text.split(":")
    if len(parts) == 2:
        host, port_str = parts
        port = int(port_str)
        if not (1 <= port <= 65535):
            raise ValueError(f"Port proxy không hợp lệ: {port}")
        return ProxyConfig(server=f"{default_scheme}://{host}:{port}")

    if len(parts) == 4:
        host, port_str, user, pwd = parts
        port = int(port_str)
        if not (1 <= port <= 65535):
            raise ValueError(f"Port proxy không hợp lệ: {port}")
        return ProxyConfig(
            server=f"{default_scheme}://{host}:{port}",
            username=user or None,
            password=pwd or None,
        )

    raise ValueError(f"Định dạng proxy không hợp lệ: {text}")


def format_proxy_url(proxy: ProxyConfig) -> str:
    """Tạo URL đầy đủ (có URL-encode user/pass nếu có) để truyền vào httpx.AsyncClient."""
    server = proxy.server.strip()
    if "://" not in server:
        server = f"http://{server}"
    parsed = urlparse(server)
    scheme = (parsed.scheme or "http").lower()
    host = parsed.hostname
    port = parsed.port
    if not host or not port:
        raise ValueError(f"Proxy server không hợp lệ: {proxy.server}")

    username = proxy.username if proxy.username is not None else parsed.username
    password = proxy.password if proxy.password is not None else parsed.password
    if username:
        u = quote(username, safe="")
        p = quote(password or "", safe="")
        return f"{scheme}://{u}:{p}@{host}:{port}"
    return f"{scheme}://{host}:{port}"


class BaseProxyProvider(ABC):
    """Interface chuẩn cho mọi nguồn cung cấp proxy (tĩnh hoặc xoay theo API)."""

    @abstractmethod
    async def acquire(
        self,
        uid: str,
        stop_event: asyncio.Event | None = None,
    ) -> ProxyConfig:
        """Lấy một ProxyConfig sẵn sàng cho UID."""

    async def release(self, uid: str, proxy: ProxyConfig | None = None) -> None:
        """Giải phóng tài nguyên/khóa nếu provider có cơ chế giữ slot."""
        return None
