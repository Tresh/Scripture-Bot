"""Recall.ai meeting bot (Zoom, Google Meet, Microsoft Teams, Webex, GoTo).

Docs: https://docs.recall.ai  -  Create Bot, Real-Time Endpoints, Send Chat Message.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import time

import httpx

from ..config import Settings

log = logging.getLogger(__name__)

JOIN_MESSAGE = ("{bot} is here to capture the transcript and share scripture "
                "references in the chat. Recording in progress.")


class RecallProvider:
    name = "recall"

    def __init__(self, settings: Settings, timeout: float = 30.0):
        self.settings = settings
        self._client = httpx.AsyncClient(timeout=timeout)

    @property
    def base_url(self) -> str:
        return f"https://{self.settings.recall_region}.recall.ai/api/v1"

    @property
    def _headers(self) -> dict:
        return {"Authorization": self.settings.recall_api_key,
                "accept": "application/json"}

    async def close(self) -> None:
        await self._client.aclose()

    async def create_bot(self, session: dict) -> dict:
        if not self.settings.recall_api_key:
            raise RuntimeError("RECALL_API_KEY is not set")
        if not self.settings.public_base_url:
            raise RuntimeError(
                "PUBLIC_BASE_URL is not set. Recall needs a public URL to send "
                "transcripts to (use ngrok or a deployed host).")

        body = {
            "meeting_url": session["meeting_url"],
            "bot_name": self.settings.bot_name,
            "metadata": {"session_id": session["id"]},
            "chat": {
                "on_bot_join": {
                    "send_to": "everyone",
                    "message": JOIN_MESSAGE.format(bot=self.settings.bot_name),
                }
            },
            "recording_config": {
                "transcript": {"provider": {"meeting_captions": {}}},
                "realtime_endpoints": [{
                    "type": "webhook",
                    "url": f"{self.settings.public_base_url}/webhooks/recall",
                    "events": ["transcript.data", "participant_events.join"],
                }],
            },
        }
        response = await self._client.post(f"{self.base_url}/bot", json=body,
                                           headers=self._headers)
        if response.status_code >= 400:
            raise RuntimeError(f"Recall create bot failed: {response.status_code} "
                               f"{response.text[:400]}")
        data = response.json()
        return {"bot_id": data.get("id"), "raw": data}

    async def send_chat_message(self, bot_id: str, message: str) -> None:
        response = await self._client.post(
            f"{self.base_url}/bot/{bot_id}/send_chat_message/",
            json={"to": "everyone", "message": message},
            headers=self._headers,
        )
        if response.status_code >= 400:
            raise RuntimeError(f"Recall chat failed: {response.status_code} "
                               f"{response.text[:300]}")

    async def get_bot(self, bot_id: str) -> dict:
        response = await self._client.get(f"{self.base_url}/bot/{bot_id}",
                                          headers=self._headers)
        response.raise_for_status()
        return response.json()


def verify_webhook(secret: str, headers: dict, body: bytes,
                   tolerance_seconds: int = 300) -> bool:
    """Verify Recall's Svix-style signature (webhook-id / -timestamp / -signature)."""
    if not secret:
        return True
    msg_id = headers.get("webhook-id")
    timestamp = headers.get("webhook-timestamp")
    signatures = headers.get("webhook-signature")
    if not (msg_id and timestamp and signatures):
        return False
    try:
        if abs(time.time() - int(timestamp)) > tolerance_seconds:
            return False
    except ValueError:
        return False

    key = secret.split("_", 1)[-1] if secret.startswith("whsec_") else secret
    signed = f"{msg_id}.{timestamp}.".encode() + body
    expected = base64.b64encode(
        hmac.new(base64.b64decode(key), signed, hashlib.sha256).digest()).decode()
    return any(hmac.compare_digest(expected, sig.split(",", 1)[-1])
               for sig in signatures.split())
