"""Meeting-bot providers.

`RecallProvider` sends a real bot into Zoom / Meet / Teams / Webex calls and posts
messages into the in-meeting chat. `SimulatorProvider` replays a sermon so the whole
pipeline can be demonstrated and tested without any credentials.
"""
from __future__ import annotations

from typing import Protocol

from ..config import Settings


class MeetingProvider(Protocol):
    name: str

    async def create_bot(self, session: dict) -> dict: ...

    async def send_chat_message(self, bot_id: str, message: str) -> None: ...

    async def close(self) -> None: ...


def build_provider(name: str, settings: Settings) -> MeetingProvider:
    if name == "recall":
        from .recall import RecallProvider
        return RecallProvider(settings)
    if name == "demo":
        from .simulator import SimulatorProvider
        return SimulatorProvider(settings)
    raise ValueError(f"unknown provider: {name}")
