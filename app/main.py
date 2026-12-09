"""HTTP surface: session control, live SSE stream, Recall webhook, recap export."""
from __future__ import annotations

import asyncio
import json
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, PlainTextResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .bible import BibleClient
from .config import settings
from .db import Database
from .events import EventBus
from .pipeline import Pipeline
from .providers.recall import verify_webhook
from .scripture import detect

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger("scripture_bot")

STATIC = Path(__file__).parent / "static"


@asynccontextmanager
async def lifespan(app: FastAPI):
    db = Database(settings.db_path)
    bus = EventBus()
    bible = BibleClient(db)
    app.state.db = db
    app.state.bus = bus
    app.state.bible = bible
    app.state.pipeline = Pipeline(db, bus, bible, settings)
    yield
    await app.state.pipeline.close()


app = FastAPI(title="Scripture Bot", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=STATIC), name="static")


class SessionIn(BaseModel):
    meeting_url: str = ""
    title: str = ""
    provider: str = "demo"
    translation: str | None = None
    auto_post: bool | None = None
    start: bool = True


class TranscriptIn(BaseModel):
    text: str
    speaker: str | None = None


class DetectIn(BaseModel):
    text: str


# --- pages ---------------------------------------------------------------
@app.get("/")
async def index() -> FileResponse:
    return FileResponse(STATIC / "index.html")


@app.get("/overlay")
async def overlay() -> FileResponse:
    return FileResponse(STATIC / "overlay.html")


@app.get("/api/health")
async def health() -> dict:
    return {"ok": True, "recall_configured": settings.has_recall,
            "public_base_url": bool(settings.public_base_url),
            "default_translation": settings.bible_translation}


# --- sessions ------------------------------------------------------------
@app.post("/api/sessions")
async def create_session(body: SessionIn, request: Request) -> dict:
    pipeline: Pipeline = request.app.state.pipeline
    try:
        session = await pipeline.create_session(
            title=body.title, provider_name=body.provider, meeting_url=body.meeting_url,
            translation=body.translation, auto_post=body.auto_post)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    if body.start:
        try:
            session = await pipeline.start(session)
        except Exception as exc:
            raise HTTPException(502, str(exc))
    return {"session": session}


@app.get("/api/sessions")
async def list_sessions(request: Request) -> dict:
    return {"sessions": request.app.state.db.list_sessions()}


@app.get("/api/sessions/{session_id}")
async def get_session(session_id: str, request: Request) -> dict:
    db: Database = request.app.state.db
    session = db.get_session(session_id)
    if not session:
        raise HTTPException(404, "session not found")
    return {"session": session, "segments": db.list_segments(session_id),
            "verses": db.list_verses(session_id)}


@app.post("/api/sessions/{session_id}/start")
async def start_session(session_id: str, request: Request) -> dict:
    pipeline: Pipeline = request.app.state.pipeline
    session = request.app.state.db.get_session(session_id)
    if not session:
        raise HTTPException(404, "session not found")
    try:
        return {"session": await pipeline.start(session)}
    except Exception as exc:
        raise HTTPException(502, str(exc))


@app.post("/api/sessions/{session_id}/end")
async def end_session(session_id: str, request: Request) -> dict:
    session = await request.app.state.pipeline.end_session(session_id)
    if not session:
        raise HTTPException(404, "session not found")
    return {"session": session}


@app.post("/api/sessions/{session_id}/transcript")
async def push_transcript(session_id: str, body: TranscriptIn, request: Request) -> dict:
    """Manual / external-caption input. Same pipeline as the live bot."""
    if not request.app.state.db.get_session(session_id):
        raise HTTPException(404, "session not found")
    verses = await request.app.state.pipeline.ingest(
        session_id, body.text, speaker=body.speaker, source="manual")
    return {"verses": verses}


@app.get("/api/sessions/{session_id}/recap.md", response_class=PlainTextResponse)
async def recap(session_id: str, request: Request) -> str:
    try:
        return request.app.state.pipeline.recap_markdown(session_id)
    except KeyError:
        raise HTTPException(404, "session not found")


# --- live stream ---------------------------------------------------------
async def _sse(channel: str, request: Request):
    bus: EventBus = request.app.state.bus
    queue = bus.subscribe(channel)
    try:
        yield f"data: {json.dumps({'type': 'hello', 'channel': channel})}\n\n"
        while True:
            try:
                event = await asyncio.wait_for(queue.get(), timeout=15)
                yield f"data: {json.dumps(event)}\n\n"
            except asyncio.TimeoutError:
                yield ": keep-alive\n\n"
    finally:
        bus.unsubscribe(channel, queue)


@app.get("/api/sessions/{session_id}/events")
async def session_events(session_id: str, request: Request) -> StreamingResponse:
    return StreamingResponse(_sse(session_id, request), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/api/overlay/events")
async def overlay_events(request: Request) -> StreamingResponse:
    return StreamingResponse(_sse("*", request), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# --- utilities -----------------------------------------------------------
@app.get("/api/verse")
async def verse(request: Request, ref: str, translation: str | None = None) -> dict:
    payload = await request.app.state.bible.lookup(ref, translation or settings.bible_translation)
    if not payload:
        raise HTTPException(404, "reference not found")
    return payload


@app.post("/api/detect")
async def detect_endpoint(body: DetectIn) -> dict:
    refs = detect(body.text, chapter_only=settings.detect_chapter_only)
    return {"references": [r.as_dict() for r in refs]}


@app.post("/webhooks/recall")
async def recall_webhook(request: Request) -> dict:
    body = await request.body()
    if not verify_webhook(settings.recall_webhook_secret, dict(request.headers), body):
        raise HTTPException(401, "invalid webhook signature")
    try:
        payload = json.loads(body or b"{}")
    except json.JSONDecodeError:
        raise HTTPException(400, "invalid json")

    db: Database = request.app.state.db
    pipeline: Pipeline = request.app.state.pipeline
    event = payload.get("event", "")
    data = payload.get("data") or {}
    bot_id = (data.get("bot") or {}).get("id") or payload.get("bot_id")
    session = db.get_session_by_bot(bot_id) if bot_id else None

    if event in ("transcript.data", "transcript.partial_data") and session:
        inner = data.get("data") or {}
        words = inner.get("words") or []
        text = "".join(w.get("text", "") for w in words).strip() or inner.get("text", "")
        speaker = (inner.get("participant") or {}).get("name")
        if event == "transcript.data" and text:
            await pipeline.ingest(session["id"], text, speaker=speaker, source="recall")
    elif event == "bot.status_change" and session:
        code = (data.get("data") or {}).get("code", "")
        status = {"in_call_recording": "live", "call_ended": "ended",
                  "done": "ended", "fatal": "error"}.get(code)
        if status:
            db.update_session(session["id"], status=status)
            await pipeline._publish(session["id"], {"type": "status", "status": status})
    return {"ok": True}
