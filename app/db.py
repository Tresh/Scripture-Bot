"""Tiny SQLite wrapper. One connection guarded by a lock keeps the app dependency-free."""
from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
import uuid

SCHEMA = """
CREATE TABLE IF NOT EXISTS sessions (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    provider    TEXT NOT NULL,
    meeting_url TEXT,
    bot_id      TEXT,
    status      TEXT NOT NULL DEFAULT 'pending',
    translation TEXT NOT NULL,
    auto_post   INTEGER NOT NULL DEFAULT 1,
    created_at  REAL NOT NULL,
    ended_at    REAL
);

CREATE TABLE IF NOT EXISTS segments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    speaker    TEXT,
    text       TEXT NOT NULL,
    source     TEXT NOT NULL DEFAULT 'transcript',
    ts         REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_segments_session ON segments(session_id, id);

CREATE TABLE IF NOT EXISTS verses (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    reference  TEXT NOT NULL,
    book       TEXT NOT NULL,
    chapter    INTEGER NOT NULL,
    verse_start INTEGER,
    verse_end  INTEGER,
    kind       TEXT NOT NULL,
    translation TEXT NOT NULL,
    text       TEXT,
    speaker    TEXT,
    detected_at REAL NOT NULL,
    posted     INTEGER NOT NULL DEFAULT 0,
    post_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_verses_session ON verses(session_id, id);

CREATE TABLE IF NOT EXISTS verse_cache (
    translation TEXT NOT NULL,
    reference   TEXT NOT NULL,
    payload     TEXT NOT NULL,
    fetched_at  REAL NOT NULL,
    PRIMARY KEY (translation, reference)
);
"""


class Database:
    def __init__(self, path: str):
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.executescript(SCHEMA)
            self._conn.commit()

    def execute(self, sql: str, params: tuple = ()) -> sqlite3.Cursor:
        with self._lock:
            cur = self._conn.execute(sql, params)
            self._conn.commit()
            return cur

    def executemany(self, sql: str, rows: list[tuple]) -> None:
        with self._lock:
            self._conn.executemany(sql, rows)
            self._conn.commit()

    def query(self, sql: str, params: tuple = ()) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()
        return [dict(row) for row in rows]

    def query_one(self, sql: str, params: tuple = ()) -> dict | None:
        rows = self.query(sql, params)
        return rows[0] if rows else None

    # --- sessions -------------------------------------------------------
    def create_session(self, title: str, provider: str, meeting_url: str,
                       translation: str, auto_post: bool) -> dict:
        session_id = "ses_" + uuid.uuid4().hex[:12]
        self.execute(
            "INSERT INTO sessions (id, title, provider, meeting_url, status, translation,"
            " auto_post, created_at) VALUES (?,?,?,?,?,?,?,?)",
            (session_id, title, provider, meeting_url, "pending", translation,
             int(auto_post), time.time()),
        )
        return self.get_session(session_id)  # type: ignore[return-value]

    def get_session(self, session_id: str) -> dict | None:
        return self.query_one("SELECT * FROM sessions WHERE id = ?", (session_id,))

    def get_session_by_bot(self, bot_id: str) -> dict | None:
        return self.query_one("SELECT * FROM sessions WHERE bot_id = ?", (bot_id,))

    def list_sessions(self, limit: int = 30) -> list[dict]:
        return self.query(
            "SELECT s.*, (SELECT COUNT(*) FROM verses v WHERE v.session_id = s.id) AS verse_count"
            " FROM sessions s ORDER BY s.created_at DESC LIMIT ?", (limit,))

    def update_session(self, session_id: str, **fields) -> None:
        if not fields:
            return
        cols = ", ".join(f"{k} = ?" for k in fields)
        self.execute(f"UPDATE sessions SET {cols} WHERE id = ?",
                     (*fields.values(), session_id))

    # --- segments -------------------------------------------------------
    def add_segment(self, session_id: str, speaker: str | None, text: str,
                    source: str = "transcript") -> dict:
        cur = self.execute(
            "INSERT INTO segments (session_id, speaker, text, source, ts) VALUES (?,?,?,?,?)",
            (session_id, speaker, text, source, time.time()),
        )
        return {"id": cur.lastrowid, "speaker": speaker, "text": text,
                "source": source, "ts": time.time()}

    def list_segments(self, session_id: str) -> list[dict]:
        return self.query("SELECT * FROM segments WHERE session_id = ? ORDER BY id", (session_id,))

    # --- verses ---------------------------------------------------------
    def add_verse(self, session_id: str, ref, translation: str, text: str | None,
                  speaker: str | None) -> dict:
        cur = self.execute(
            "INSERT INTO verses (session_id, reference, book, chapter, verse_start, verse_end,"
            " kind, translation, text, speaker, detected_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (session_id, ref.reference, ref.book, ref.chapter, ref.verse_start, ref.verse_end,
             ref.kind, translation, text, speaker, time.time()),
        )
        return self.query_one("SELECT * FROM verses WHERE id = ?", (cur.lastrowid,))  # type: ignore

    def mark_posted(self, verse_id: int, ok: bool, error: str | None = None) -> None:
        self.execute("UPDATE verses SET posted = ?, post_error = ? WHERE id = ?",
                     (int(ok), error, verse_id))

    def list_verses(self, session_id: str) -> list[dict]:
        return self.query("SELECT * FROM verses WHERE session_id = ? ORDER BY id", (session_id,))

    def last_verse_time(self, session_id: str, reference: str) -> float | None:
        row = self.query_one(
            "SELECT detected_at FROM verses WHERE session_id = ? AND reference = ?"
            " ORDER BY id DESC LIMIT 1", (session_id, reference))
        return row["detected_at"] if row else None

    # --- verse text cache -----------------------------------------------
    def cache_get(self, translation: str, reference: str) -> dict | None:
        row = self.query_one(
            "SELECT payload FROM verse_cache WHERE translation = ? AND reference = ?",
            (translation, reference))
        return json.loads(row["payload"]) if row else None

    def cache_put(self, translation: str, reference: str, payload: dict) -> None:
        self.execute(
            "INSERT OR REPLACE INTO verse_cache (translation, reference, payload, fetched_at)"
            " VALUES (?,?,?,?)",
            (translation, reference, json.dumps(payload), time.time()))
