"""
Content Engine (`fb-scenario-scheduler`):
- Spintax đa tầng (`SpintaxCommentGenerator`)
- Media ngẫu nhiên từ thư mục ảnh (`pick_random_media`)
- Interface `AICommentGenerator` (`OpenAICompatibleCommentGenerator`) sinh bình luận tự nhiên theo ngữ cảnh bài viết,
  tự động fallback về Spintax khi tắt AI hoặc lỗi mạng.
"""

from __future__ import annotations

import logging
import random
from abc import ABC, abstractmethod
from pathlib import Path

import httpx

from browser_engine.safe_page import parse_spintax

logger = logging.getLogger("bincare.content_engine")

_MEDIA_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif"}


def pick_random_media(media_dir: Path | None, rng: random.Random | None = None) -> Path | None:
    """Chọn ngẫu nhiên 1 file ảnh hợp lệ trong thư mục media."""
    if not media_dir or not media_dir.exists() or not media_dir.is_dir():
        return None
    files = sorted(p for p in media_dir.iterdir() if p.is_file() and p.suffix.lower() in _MEDIA_EXTS)
    if not files:
        return None
    r = rng or random
    return r.choice(files)


class BaseCommentGenerator(ABC):
    """Interface chuẩn cho bộ sinh nội dung bình luận."""

    @abstractmethod
    async def generate(
        self,
        context_text: str,
        fallback_template: str,
        rng: random.Random | None = None,
    ) -> str:
        """Sinh chuỗi bình luận cuối cùng (đã xử lý Spintax hoặc AI)."""


class SpintaxCommentGenerator(BaseCommentGenerator):
    """Giải mã mẫu Spintax đa tầng `{A|B|{C|D}}`."""

    async def generate(
        self,
        context_text: str,
        fallback_template: str,
        rng: random.Random | None = None,
    ) -> str:
        return parse_spintax(fallback_template, rng=rng).strip()


class OpenAICompatibleCommentGenerator(BaseCommentGenerator):
    """
    Bộ sinh bình luận bằng LLM (chuẩn OpenAI Chat Completions API) đọc ngữ cảnh bài viết.
    Tự động fallback sang Spintax nếu thiếu API key hoặc lỗi mạng.
    """

    def __init__(
        self,
        api_key: str,
        base_url: str = "https://api.openai.com/v1",
        model: str = "gpt-4o-mini",
        timeout_sec: float = 15.0,
        uid: str = "-",
    ) -> None:
        self.api_key = api_key.strip()
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.timeout_sec = timeout_sec
        self.uid = uid

    async def generate(
        self,
        context_text: str,
        fallback_template: str,
        rng: random.Random | None = None,
    ) -> str:
        if not self.api_key:
            return parse_spintax(fallback_template, rng=rng).strip()

        prompt = (
            "Viết 1 bình luận tiếng Việt ngắn gọn, tự nhiên, lịch sự (10–25 từ, không hashtag spam) "
            f"phù hợp với nội dung bài viết sau:\n{context_text[:500]}"
        )
        try:
            async with httpx.AsyncClient(timeout=self.timeout_sec, trust_env=False) as client:
                resp = await client.post(
                    f"{self.base_url}/chat/completions",
                    headers={"Authorization": f"Bearer {self.api_key}"},
                    json={
                        "model": self.model,
                        "messages": [
                            {"role": "system", "content": "Bạn là người dùng Facebook Việt Nam viết bình luận tự nhiên."},
                            {"role": "user", "content": prompt},
                        ],
                        "temperature": 0.9,
                        "max_tokens": 80,
                    },
                )
                resp.raise_for_status()
                data = resp.json()
                text = (
                    ((data.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
                ).strip()
                if text:
                    return text
        except Exception as err:
            logger.warning("[%s] [CONTENT] AI comment lỗi, fallback sang Spintax: %s", self.uid, err)

        return parse_spintax(fallback_template, rng=rng).strip()
