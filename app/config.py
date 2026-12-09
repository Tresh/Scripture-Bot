"""Configuration loaded from environment variables (and an optional .env file)."""
from __future__ import annotations

import os
from dataclasses import dataclass


def _load_dotenv(path: str = ".env") -> None:
    if not os.path.exists(path):
        return
    with open(path, encoding="utf-8") as fh:
        for raw in fh:
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def _bool(name: str, default: bool) -> bool:
    return os.getenv(name, str(default)).strip().lower() in {"1", "true", "yes", "on"}


_load_dotenv()


@dataclass(frozen=True)
class Settings:
    recall_api_key: str = os.getenv("RECALL_API_KEY", "")
    recall_region: str = os.getenv("RECALL_REGION", "us-west-2")
    public_base_url: str = os.getenv("PUBLIC_BASE_URL", "").rstrip("/")

    bible_translation: str = os.getenv("BIBLE_TRANSLATION", "kjv")
    bible_api_base: str = os.getenv("BIBLE_API_BASE", "https://bible-api.com")

    bot_name: str = os.getenv("BOT_NAME", "Scripture Bot")
    auto_post_chat: bool = _bool("AUTO_POST_CHAT", True)
    verse_cooldown_seconds: int = int(os.getenv("VERSE_COOLDOWN_SECONDS", "90"))
    detect_chapter_only: bool = _bool("DETECT_CHAPTER_ONLY", True)

    recall_webhook_secret: str = os.getenv("RECALL_WEBHOOK_SECRET", "")
    db_path: str = os.getenv("DB_PATH", "data/scripture.db")

    @property
    def has_recall(self) -> bool:
        return bool(self.recall_api_key)


settings = Settings()
