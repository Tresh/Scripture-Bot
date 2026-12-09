"""In-process pub/sub used to push live updates to browsers over SSE."""
from __future__ import annotations

import asyncio
from collections import defaultdict


class EventBus:
    def __init__(self) -> None:
        self._subs: dict[str, set[asyncio.Queue]] = defaultdict(set)

    def subscribe(self, channel: str) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue(maxsize=500)
        self._subs[channel].add(queue)
        return queue

    def unsubscribe(self, channel: str, queue: asyncio.Queue) -> None:
        self._subs[channel].discard(queue)

    async def publish(self, channel: str, event: dict) -> None:
        for queue in list(self._subs.get(channel, ())):
            try:
                queue.put_nowait(event)
            except asyncio.QueueFull:
                pass
