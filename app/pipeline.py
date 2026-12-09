"""The pipeline: transcript in, detected scripture out.

Every provider (real bot or demo replay) feeds the same `ingest()` call, so the
detection, lookup, chat-posting and live-streaming logic is identical everywhere.
"""
from __future__ import annotations

import asyncio
import datetime as dt
import logging
import time

from .bible import BibleClient
from .config import Settings
from .db import Database
from .events import EventBus
from .providers import MeetingProvider, build_provider
from .scripture import Reference, detect, normalize

log = logging.getLogger(__name__)


def format_chat_message(verse: dict) -> str:
    """Short, readable in-meeting chat message (Zoom limit is 4096 chars)."""
    head = f"📖 {verse['reference']} ({verse['translation'].upper()})"
    text = verse.get("text") or ""
    limit = 700 if verse["kind"] == "chapter" else 1000
    if len(text) > limit:
        text = text[:limit].rsplit(" ", 1)[0] + " …"
    return f"{head}\n\n\"{text}\"" if text else head


class Pipeline:
    def __init__(self, db: Database, bus: EventBus, bible: BibleClient, settings: Settings):
        self.db = db
        self.bus = bus
        self.bible = bible
        self.settings = settings
        self._providers: dict[str, MeetingProvider] = {}
        self._demo_tasks: dict[str, asyncio.Task] = {}
        self._tails: dict[str, str] = {}

    def provider(self, name: str) -> MeetingProvider:
        if name not in self._providers:
            self._providers[name] = build_provider(name, self.settings)
        return self._providers[name]

    async def close(self) -> None:
        for task in self._demo_tasks.values():
            task.cancel()
        for provider in self._providers.values():
            await provider.close()
        await self.bible.close()

    # --- lifecycle ------------------------------------------------------
    async def create_session(self, title: str, provider_name: str, meeting_url: str,
                             translation: str | None = None,
                             auto_post: bool | None = None) -> dict:
        if provider_name == "recall" and not self.settings.has_recall:
            raise ValueError("RECALL_API_KEY is not configured on the server.")
        session = self.db.create_session(
            title=title or "Untitled meeting",
            provider=provider_name,
            meeting_url=meeting_url,
            translation=translation or self.settings.bible_translation,
            auto_post=self.settings.auto_post_chat if auto_post is None else auto_post,
        )
        await self._publish(session["id"], {"type": "session", "session": session})
        return session

    async def start(self, session: dict) -> dict:
        provider = self.provider(session["provider"])
        try:
            result = await provider.create_bot(session)
        except Exception as exc:  # surface the provider error to the UI
            self.db.update_session(session["id"], status="error")
            await self._publish(session["id"], {"type": "status", "status": "error",
                                                "error": str(exc)})
            raise
        self.db.update_session(session["id"], bot_id=result.get("bot_id"),
                               status="joining")
        session = self.db.get_session(session["id"])
        await self._publish(session["id"], {"type": "status", "status": "joining",
                                            "session": session})
        if session["provider"] == "demo":
            self.db.update_session(session["id"], status="live")
            session = self.db.get_session(session["id"])
            await self._publish(session["id"], {"type": "status", "status": "live",
                                                "session": session})
            self._demo_tasks[session["id"]] = asyncio.create_task(
                self._run_demo(session["id"]))
        return session

    async def end_session(self, session_id: str) -> dict | None:
        task = self._demo_tasks.pop(session_id, None)
        if task:
            task.cancel()
        self._tails.pop(session_id, None)
        self.db.update_session(session_id, status="ended", ended_at=time.time())
        session = self.db.get_session(session_id)
        await self._publish(session_id, {"type": "status", "status": "ended",
                                         "session": session})
        return session

    # --- ingest ---------------------------------------------------------
    async def ingest(self, session_id: str, text: str, speaker: str | None = None,
                     source: str = "transcript") -> list[dict]:
        session = self.db.get_session(session_id)
        if not session or not text.strip():
            return []
        segment = self.db.add_segment(session_id, speaker, text.strip(), source)
        await self._publish(session_id, {"type": "segment", "segment": segment})

        # Transcript segments are cut by the caption provider, often mid-reference
        # ("...turn with me to John three" / "sixteen, for God so loved..."). Detect
        # on the previous tail plus this segment, then keep only the new hits.
        prev = self._tails.get(session_id, "")
        combined = f"{prev} {text}".strip() if prev else text
        self._tails[session_id] = text[-120:]
        new_refs = detect(combined, chapter_only=self.settings.detect_chapter_only)
        if prev:
            already = {r.reference for r in detect(prev, chapter_only=self.settings.detect_chapter_only)}
            new_refs = [r for r in new_refs if r.reference not in already]

        # If the segment ends on a number, a chapter-only hit may be the first half
        # of "John three ... sixteen". Wait for the next segment, which re-detects
        # with more context and will produce the verse-level reference.
        tail_token = (normalize(combined).split() or [""])[-1]
        if tail_token.isdigit():
            new_refs = [r for r in new_refs
                        if not (r.kind == "chapter" and str(r.chapter) == tail_token)]

        created: list[dict] = []
        for ref in new_refs:
            verse = await self._record_reference(session, ref, speaker)
            if verse:
                created.append(verse)
        return created

    async def _record_reference(self, session: dict, ref: Reference,
                                speaker: str | None) -> dict | None:
        last = self.db.last_verse_time(session["id"], ref.reference)
        if last and time.time() - last < self.settings.verse_cooldown_seconds:
            return None

        payload = await self.bible.lookup(ref.reference, session["translation"])
        text = payload["text"] if payload else None
        verse = self.db.add_verse(session["id"], ref, session["translation"], text, speaker)

        if session["auto_post"]:
            provider = self.provider(session["provider"])
            if payload and session.get("bot_id"):
                try:
                    await provider.send_chat_message(session["bot_id"],
                                                     format_chat_message(verse))
                    self.db.mark_posted(verse["id"], True)
                    verse["posted"] = 1
                except Exception as exc:
                    log.warning("chat post failed: %s", exc)
                    self.db.mark_posted(verse["id"], False, str(exc))
                    verse["post_error"] = str(exc)
            elif not payload:
                self.db.mark_posted(verse["id"], False, "verse text not found")

        verse["translation_name"] = payload["translation_name"] if payload else None
        await self._publish(session["id"], {"type": "verse", "verse": verse})
        return verse

    # --- demo -----------------------------------------------------------
    async def _run_demo(self, session_id: str) -> None:
        from .providers.simulator import SERMON
        try:
            for speaker, line, pause in SERMON:
                await asyncio.sleep(pause * 1.2)
                await self.ingest(session_id, line, speaker=speaker, source="demo")
            await self.end_session(session_id)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("demo run failed")

    # --- helpers --------------------------------------------------------
    async def _publish(self, session_id: str, event: dict) -> None:
        await self.bus.publish(session_id, event)
        await self.bus.publish("*", event)

    def recap_markdown(self, session_id: str) -> str:
        session = self.db.get_session(session_id)
        if not session:
            raise KeyError(session_id)
        verses = self.db.list_verses(session_id)
        segments = self.db.list_segments(session_id)
        created = dt.datetime.fromtimestamp(session["created_at"]).strftime("%d %b %Y, %H:%M")

        lines = [f"# {session['title']}", "",
                 f"*{created}* · {len(verses)} scripture reference(s) · "
                 f"{session['translation'].upper()}", "", "## Scripture referenced", ""]
        if not verses:
            lines += ["_No scripture references were detected._", ""]
        for verse in verses:
            lines += [f"### {verse['reference']} ({verse['translation'].upper()})"]
            if verse.get("text"):
                lines += [f"> {verse['text']}", ""]
            meta = []
            if verse.get("speaker"):
                meta.append(f"first mentioned by {verse['speaker']}")
            if verse.get("post_error"):
                meta.append(f"chat post failed: {verse['post_error']}")
            if meta:
                lines += [f"_{'; '.join(meta)}_", ""]

        lines += ["## Transcript", ""]
        for seg in segments:
            who = seg.get("speaker") or "Speaker"
            lines.append(f"**{who}:** {seg['text']}")
        lines.append("")
        return "\n".join(lines)
