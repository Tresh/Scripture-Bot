"""Verse text lookup.

bible-api.com needs no key and serves public-domain translations (KJV, WEB, ASV...).
Text never changes, so every lookup is cached in SQLite; the free endpoint is also
rate-limited to ~15 requests / 30s, which the cache keeps us well under.
"""
from __future__ import annotations

import asyncio
import re
import time
import urllib.parse

import httpx

from .config import settings
from .db import Database


class BibleClient:
    def __init__(self, db: Database, base_url: str | None = None, timeout: float = 20.0):
        self.db = db
        self.base_url = (base_url or settings.bible_api_base).rstrip("/")
        self._client = httpx.AsyncClient(timeout=timeout)
        self._lock = asyncio.Lock()
        self._last_call = 0.0
        self._min_interval = 0.4

    async def close(self) -> None:
        await self._client.aclose()

    async def lookup(self, reference: str, translation: str) -> dict | None:
        cached = self.db.cache_get(translation, reference)
        if cached:
            return cached

        async with self._lock:  # serialise + pace calls to the free API
            wait = self._min_interval - (time.monotonic() - self._last_call)
            if wait > 0:
                await asyncio.sleep(wait)
            try:
                response = await self._client.get(
                    f"{self.base_url}/{urllib.parse.quote(reference)}",
                    params={"translation": translation},
                )
            finally:
                self._last_call = time.monotonic()

        if response.status_code == 404:
            return None
        response.raise_for_status()
        data = response.json()
        payload = {
            "reference": data.get("reference", reference),
            "text": re.sub(r"\s+", " ", data.get("text", "")).strip(),
            "translation": data.get("translation_id", translation),
            "translation_name": data.get("translation_name", translation.upper()),
            "verses": [
                {"verse": v.get("verse"), "text": re.sub(r"\s+", " ", v.get("text", "")).strip()}
                for v in data.get("verses", [])
            ],
        }
        self.db.cache_put(translation, reference, payload)
        return payload
