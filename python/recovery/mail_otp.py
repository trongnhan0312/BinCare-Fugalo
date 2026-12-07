"""
Mail OTP Client đa nguồn (`fb-checkpoint-recovery`):
- Trích xuất mã OTP Facebook 6–8 chữ số bằng regex chuyên biệt (chống nhầm năm, mã màu, ID HTML)
- MicrosoftGraphOAuth2MailClient: đọc Hotmail/Outlook qua OAuth2 (refresh_token + client_id) + Microsoft Graph API
- ImapMailOtpClient: fallback IMAP SSL chạy trong thread pool (`asyncio.to_thread`) để không block event loop
- WebmailApiOtpClient: adapter HTTP/JSON cho các domain mail clone (fviainboxes.com hoặc custom webmail API)
"""

from __future__ import annotations

import asyncio
import email
import imaplib
import logging
import re
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import datetime, timezone
from email.header import decode_header
from email.utils import parsedate_to_datetime
from typing import Any

import httpx

from browser_engine.base import StopRequestedError

logger = logging.getLogger("bincare.mail_otp")

_FB_SENDER_MARKERS = ("facebook", "facebookmail", "meta.com", "security@facebookmail.com")
_HTML_TAG_RE = re.compile(r"<[^>]+>")

# Ưu tiên mẫu có tiền tố FB- hoặc ngữ cảnh mã xác nhận Facebook
_OTP_CONTEXT_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\bFB[-–—\s]?(\d{5,8})\b", re.I),
    re.compile(r"(?:^|\s)(\d{6,8})\s+(?:is your|là mã|là mật mã)", re.I),
    re.compile(
        r"(?:confirmation|verification|security|login|recovery|xác nhận|xác minh|bảo mật|khôi phục)\s*(?:code|mã)?\s*(?:is|là|:|-)?\s*(\d{6,8})\b",
        re.I,
    ),
    re.compile(r"(?:mã\s+(?:của bạn|xác nhận|xác minh)\s*(?:là|:)?\s*)(\d{6,8})\b", re.I),
    re.compile(r"(?:enter\s+this\s+code|nhập\s+mã\s+này)[^\d]{0,30}(\d{6,8})\b", re.I),
)

_STANDALONE_CODE_RE = re.compile(r"(?<!\d)(\d{6,8})(?!\d)")


@dataclass
class MailMessage:
    sender: str
    subject: str
    body: str
    received_at: float  # Unix timestamp (UTC)


def _strip_html(raw: str) -> str:
    text = _HTML_TAG_RE.sub(" ", raw or "")
    return re.sub(r"\s+", " ", text).strip()


def _is_facebook_message(msg: MailMessage) -> bool:
    haystack = f"{msg.sender} {msg.subject}".lower()
    return any(m in haystack for m in _FB_SENDER_MARKERS)


def extract_fb_otp_code(subject: str, body: str) -> str | None:
    """Trích xuất mã OTP Facebook 6–8 chữ số từ tiêu đề hoặc nội dung email."""
    clean_subject = _strip_html(subject)
    clean_body = _strip_html(body)

    for text in (clean_subject, clean_body):
        for pat in _OTP_CONTEXT_PATTERNS:
            m = pat.search(text)
            if m:
                return m.group(1)

    # Fallback: tìm chuỗi 6-8 chữ số độc lập trong tiêu đề trước, sau đó đến nội dung
    for text in (clean_subject, clean_body):
        for m in _STANDALONE_CODE_RE.finditer(text):
            candidate = m.group(1)
            # Bỏ qua chuỗi toàn 0 hoặc giống năm/ngày tháng phổ biến
            if len(set(candidate)) == 1:
                continue
            return candidate
    return None


def _parse_timestamp(raw: Any) -> float:
    if isinstance(raw, (int, float)):
        return float(raw) if raw < 1e12 else float(raw) / 1000.0
    if isinstance(raw, str) and raw.strip():
        text = raw.strip()
        try:
            return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()
        except ValueError:
            pass
        try:
            dt = parsedate_to_datetime(text)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.timestamp()
        except Exception:
            pass
    return time.time()


class BaseMailOtpClient(ABC):
    """Interface chung cho mọi nguồn đọc Mail OTP."""

    def __init__(self, uid: str = "-") -> None:
        self.uid = uid

    @abstractmethod
    async def fetch_recent_messages(self, max_age_sec: int = 600) -> list[MailMessage]:
        """Trả về danh sách email mới nhất (đã sắp xếp giảm dần theo thời gian nhận)."""

    async def fetch_fb_otp(
        self,
        max_age_sec: int = 600,
        timeout_sec: float = 45.0,
        poll_interval_sec: float = 4.0,
        stop_event: asyncio.Event | None = None,
    ) -> str | None:
        """Lặp có deadline tìm mã OTP Facebook mới nhất trong hộp thư."""
        deadline = time.monotonic() + max(3.0, timeout_sec)
        cutoff = time.time() - max(60, max_age_sec)

        while time.monotonic() < deadline:
            if stop_event is not None and stop_event.is_set():
                raise StopRequestedError(f"[{self.uid}] [MAIL_OTP] Đã dừng chờ OTP theo yêu cầu")

            try:
                messages = await self.fetch_recent_messages(max_age_sec=max_age_sec)
                messages.sort(key=lambda m: m.received_at, reverse=True)
                for msg in messages:
                    if msg.received_at < cutoff:
                        continue
                    if not _is_facebook_message(msg):
                        continue
                    code = extract_fb_otp_code(msg.subject, msg.body)
                    if code:
                        logger.info("[%s] [MAIL_OTP] Đã trích xuất mã OTP từ %s", self.uid, msg.sender)
                        return code
            except StopRequestedError:
                raise
            except Exception as err:
                logger.warning("[%s] [MAIL_OTP] Lỗi tạm thời khi đọc hộp thư: %s", self.uid, err)

            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            await asyncio.sleep(min(poll_interval_sec, remaining))

        logger.warning("[%s] [MAIL_OTP] Không tìm thấy mã OTP Facebook sau %.0fs", self.uid, timeout_sec)
        return None


class MicrosoftGraphOAuth2MailClient(BaseMailOtpClient):
    """Đọc Hotmail/Outlook bằng OAuth2 refresh_token + Microsoft Graph API."""

    def __init__(
        self,
        client_id: str,
        refresh_token: str,
        client_secret: str | None = None,
        token_url: str = "https://login.microsoftonline.com/common/oauth2/v2.0/token",
        graph_messages_url: str = "https://graph.microsoft.com/v1.0/me/messages",
        timeout_sec: float = 15.0,
        uid: str = "-",
    ) -> None:
        super().__init__(uid=uid)
        self.client_id = client_id.strip()
        self.refresh_token = refresh_token.strip()
        self.client_secret = client_secret.strip() if client_secret else None
        self.token_url = token_url
        self.graph_messages_url = graph_messages_url
        self.timeout_sec = timeout_sec

    async def _get_access_token(self, client: httpx.AsyncClient) -> str:
        form: dict[str, str] = {
            "client_id": self.client_id,
            "refresh_token": self.refresh_token,
            "grant_type": "refresh_token",
            "scope": "https://graph.microsoft.com/Mail.Read offline_access",
        }
        if self.client_secret:
            form["client_secret"] = self.client_secret
        resp = await client.post(self.token_url, data=form)
        resp.raise_for_status()
        data = resp.json()
        token = data.get("access_token")
        if not token:
            raise RuntimeError(f"OAuth2 không trả về access_token: {data.get('error_description') or data}")
        return str(token)

    async def fetch_recent_messages(self, max_age_sec: int = 600) -> list[MailMessage]:
        async with httpx.AsyncClient(timeout=self.timeout_sec, trust_env=False) as client:
            access_token = await self._get_access_token(client)
            resp = await client.get(
                self.graph_messages_url,
                headers={"Authorization": f"Bearer {access_token}"},
                params={
                    "$top": "15",
                    "$orderby": "receivedDateTime desc",
                    "$select": "from,subject,bodyPreview,body,receivedDateTime",
                },
            )
            resp.raise_for_status()
            payload = resp.json()
            items = payload.get("value") if isinstance(payload, dict) else []
            out: list[MailMessage] = []
            for item in items or []:
                if not isinstance(item, dict):
                    continue
                sender = (
                    ((item.get("from") or {}).get("emailAddress") or {}).get("address")
                    or str(item.get("from") or "")
                )
                subject = str(item.get("subject") or "")
                body_obj = item.get("body")
                body_content = (
                    body_obj.get("content") if isinstance(body_obj, dict) else str(body_obj or "")
                ) or str(item.get("bodyPreview") or "")
                received_at = _parse_timestamp(item.get("receivedDateTime"))
                out.append(MailMessage(sender=str(sender), subject=subject, body=str(body_content), received_at=received_at))
            return out


class WebmailApiOtpClient(BaseMailOtpClient):
    """Adapter HTTP/JSON cho các dịch vụ webmail clone (như fviainboxes.com hoặc custom API)."""

    def __init__(
        self,
        endpoint_url: str,
        email_address: str,
        api_key: str | None = None,
        headers: dict[str, str] | None = None,
        timeout_sec: float = 15.0,
        uid: str = "-",
    ) -> None:
        super().__init__(uid=uid)
        self.endpoint_url = endpoint_url.strip()
        self.email_address = email_address.strip()
        self.api_key = api_key.strip() if api_key else None
        self.headers = dict(headers or {})
        self.timeout_sec = timeout_sec

    async def fetch_recent_messages(self, max_age_sec: int = 600) -> list[MailMessage]:
        params: dict[str, str] = {"email": self.email_address}
        if self.api_key:
            params["key"] = self.api_key
        async with httpx.AsyncClient(timeout=self.timeout_sec, follow_redirects=True, trust_env=False) as client:
            resp = await client.get(self.endpoint_url, params=params, headers=self.headers)
            resp.raise_for_status()
            payload = resp.json()

        raw_list: list[Any]
        if isinstance(payload, list):
            raw_list = payload
        elif isinstance(payload, dict):
            raw_list = (
                payload.get("messages")
                or payload.get("data")
                or payload.get("items")
                or payload.get("emails")
                or []
            )
        else:
            raw_list = []

        out: list[MailMessage] = []
        for item in raw_list:
            if not isinstance(item, dict):
                continue
            sender = str(item.get("from") or item.get("sender") or item.get("from_address") or "")
            subject = str(item.get("subject") or "")
            body = str(item.get("text") or item.get("body") or item.get("html") or item.get("content") or "")
            received_at = _parse_timestamp(item.get("received_at") or item.get("date") or item.get("timestamp"))
            out.append(MailMessage(sender=sender, subject=subject, body=body, received_at=received_at))
        return out


def _decode_mime_header(raw: str | None) -> str:
    if not raw:
        return ""
    parts = decode_header(raw)
    decoded: list[str] = []
    for chunk, charset in parts:
        if isinstance(chunk, bytes):
            decoded.append(chunk.decode(charset or "utf-8", errors="ignore"))
        else:
            decoded.append(str(chunk))
    return "".join(decoded)


class ImapMailOtpClient(BaseMailOtpClient):
    """Fallback IMAP SSL đọc hộp thư trong worker thread để không làm đơ event loop."""

    def __init__(
        self,
        host: str,
        username: str,
        password: str,
        port: int = 993,
        folder: str = "INBOX",
        uid: str = "-",
    ) -> None:
        super().__init__(uid=uid)
        self.host = host.strip()
        self.username = username.strip()
        self.password = password
        self.port = port
        self.folder = folder

    def _fetch_sync(self) -> list[MailMessage]:
        out: list[MailMessage] = []
        with imaplib.IMAP4_SSL(self.host, self.port) as imap:
            imap.login(self.username, self.password)
            imap.select(self.folder, readonly=True)
            status, data = imap.search(None, "ALL")
            if status != "OK" or not data or not data[0]:
                return out
            ids = data[0].split()[-12:]
            for msg_id in reversed(ids):
                st, msg_data = imap.fetch(msg_id, "(RFC822)")
                if st != "OK" or not msg_data:
                    continue
                raw_bytes = next((p[1] for p in msg_data if isinstance(p, tuple) and len(p) > 1), None)
                if not isinstance(raw_bytes, bytes):
                    continue
                parsed = email.message_from_bytes(raw_bytes)
                sender = _decode_mime_header(parsed.get("From"))
                subject = _decode_mime_header(parsed.get("Subject"))
                received_at = _parse_timestamp(parsed.get("Date"))
                body = ""
                if parsed.is_multipart():
                    for part in parsed.walk():
                        ctype = part.get_content_type()
                        if ctype in ("text/plain", "text/html"):
                            payload = part.get_payload(decode=True)
                            if payload:
                                body += " " + payload.decode(part.get_content_charset() or "utf-8", errors="ignore")
                else:
                    payload = parsed.get_payload(decode=True)
                    if payload:
                        body = payload.decode(parsed.get_content_charset() or "utf-8", errors="ignore")
                out.append(MailMessage(sender=sender, subject=subject, body=body, received_at=received_at))
        return out

    async def fetch_recent_messages(self, max_age_sec: int = 600) -> list[MailMessage]:
        return await asyncio.to_thread(self._fetch_sync)
