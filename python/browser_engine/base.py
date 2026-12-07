"""Abstract Adapter Interface và các kiểu dữ liệu chuẩn cho Browser Engine trong BinCare."""

from __future__ import annotations

from abc import ABC, abstractmethod
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path
from typing import Any

from playwright.async_api import BrowserContext


class BrowserClosedError(RuntimeError):
    """Ném ra khi trình duyệt, context hoặc tab bị đóng/crash giữa chừng để thoát luồng sạch sẽ."""


class StopRequestedError(RuntimeError):
    """Ném ra khi người dùng yêu cầu dừng (stop/cancel) luồng đang chạy."""


class AccountSessionStatus(str, Enum):
    LIVE = "LIVE"
    LOGGED_OUT = "LOGGED_OUT"
    PRE_AUTH_CAPTCHA = "PRE_AUTH_CAPTCHA"
    NEED_CAPTCHA = "NEED_CAPTCHA"
    TWO_FACTOR_APP_APPROVAL = "TWO_FACTOR_APP_APPROVAL"
    TWO_FACTOR_CODE_INPUT = "TWO_FACTOR_CODE_INPUT"
    TRUST_DEVICE = "TRUST_DEVICE"
    CHECKPOINT_956 = "CHECKPOINT_956"
    CHECKPOINT_282 = "CHECKPOINT_282"
    ACTION_BLOCKED = "ACTION_BLOCKED"
    UNKNOWN = "UNKNOWN"


@dataclass(slots=True)
class ProxyConfig:
    server: str  # VD: "http://1.2.3.4:8080" hoặc "socks5://1.2.3.4:1080"
    username: str | None = None
    password: str | None = None

    def to_playwright_dict(self) -> dict[str, str]:
        data: dict[str, str] = {"server": self.server}
        if self.username:
            data["username"] = self.username
        if self.password:
            data["password"] = self.password
        return data


@dataclass(slots=True)
class AccountConfig:
    uid: str
    proxy: ProxyConfig | None = None
    email: str | None = None
    fb_password: str | None = None
    raw_cookie: str | None = None
    cookies: list[dict[str, Any]] = field(default_factory=list)
    two_fa_secret: str | None = None


@dataclass(slots=True)
class SessionResult:
    uid: str
    ok: bool
    status: AccountSessionStatus = AccountSessionStatus.UNKNOWN
    url: str = ""
    cookies: list[dict[str, Any]] = field(default_factory=list)
    message: str = ""
    error: str | None = None
    debug_dir: str | None = None


class BaseBrowserEngine(ABC):
    """Lớp trừu tượng chuẩn cho mọi Browser Engine trong BinCare."""

    def __init__(
        self,
        profiles_dir: Path,
        max_concurrent: int = 5,
        headless: bool = False,
    ) -> None:
        self.profiles_dir = Path(profiles_dir)
        self.profiles_dir.mkdir(parents=True, exist_ok=True)
        self.max_concurrent = max(1, max_concurrent)
        self.headless = headless

    @abstractmethod
    def get_profile_dir(self, uid: str) -> Path:
        """Trả về thư mục gốc của profile theo UID."""

    @abstractmethod
    def open_context(
        self,
        account: AccountConfig,
        headless: bool | None = None,
    ) -> AbstractAsyncContextManager[BrowserContext]:
        """Mở BrowserContext cô lập cho tài khoản, có kiểm soát đồng thời & dọn dẹp tài nguyên."""
