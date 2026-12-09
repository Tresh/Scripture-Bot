"""Demo provider: replays a sermon so the pipeline runs with zero credentials."""
from __future__ import annotations

import asyncio
import logging

from ..config import Settings

log = logging.getLogger(__name__)

# (speaker, line, pause before the line in seconds)
SERMON: list[tuple[str, str, float]] = [
    ("Pastor Daniel", "Good morning, church. Let's open our Bibles together this morning.", 0.6),
    ("Pastor Daniel", "Turn with me to Romans chapter eight, verse twenty eight.", 1.2),
    ("Pastor Daniel", "And we know that all things work together for good to them that love God.", 1.4),
    ("Pastor Daniel", "Before we go further, hear this promise from John three sixteen.", 1.0),
    ("Pastor Daniel", "For God so loved the world that he gave his only begotten Son.", 1.4),
    ("Pastor Daniel", "Some of you are carrying something heavy this morning, and no one sees it.", 1.0),
    ("Pastor Daniel", "Mark 2 events happened in your life this week, but God was not surprised.", 1.0),
    ("Pastor Daniel", "Read Psalm twenty three with me, church.", 1.0),
    ("Congregation", "The Lord is my shepherd, I shall not want.", 1.2),
    ("Pastor Daniel", "Now listen to First Corinthians thirteen, four through seven.", 1.2),
    ("Pastor Daniel", "Love suffers long and is kind; love does not envy.", 1.4),
    ("Pastor Daniel", "In the book of Ephesians two, Paul tells us we are saved by grace.", 1.2),
    ("Pastor Daniel", "Lamentations three twenty two through twenty three says his mercies are new.", 1.2),
    ("Pastor Daniel", "Write down Philippians four, six and seven. Be anxious for nothing.", 1.4),
    ("Pastor Daniel", "And second Timothy one seven, God has not given us a spirit of fear.", 1.2),
    ("Pastor Daniel", "Psalm one hundred nineteen verse one oh five, thy word is a lamp.", 1.2),
    ("Pastor Daniel", "Isaiah fifty three five tells us he was wounded for our transgressions.", 1.2),
    ("Pastor Daniel", "One more, church. Joshua one nine, be strong and of a good courage.", 1.2),
    ("Pastor Daniel", "Jude three says contend earnestly for the faith.", 1.0),
    ("Pastor Daniel", "Revelation twenty one verse four, no more tears, no more pain.", 1.4),
    ("Pastor Daniel", "Church, take these verses home with you this week. God bless you.", 1.0),
]


class SimulatorProvider:
    name = "demo"

    def __init__(self, settings: Settings):
        self.settings = settings
        self.sent_messages: list[str] = []

    async def close(self) -> None:
        return None

    async def create_bot(self, session: dict) -> dict:
        return {"bot_id": f"sim_{session['id']}"}

    async def send_chat_message(self, bot_id: str, message: str) -> None:
        self.sent_messages.append(message)
        log.info("simulated chat -> %s", message.splitlines()[0])
        await asyncio.sleep(0)
