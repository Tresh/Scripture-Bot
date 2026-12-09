"""Fill the verse cache from the bundled KJV so lookups never touch the network.

    python scripts/seed_verse_cache.py

Seeds every single verse and every whole chapter (31k + 1.2k rows, a few MB).
Multi-verse ranges are still fetched once from bible-api.com and cached after that.
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.config import settings  # noqa: E402
from app.db import Database  # noqa: E402

KJV = ROOT / "web" / "data" / "kjv.json"


def payload(reference: str, verses: list[dict], translation: str) -> dict:
    return {
        "reference": reference,
        "text": " ".join(v["text"] for v in verses).strip(),
        "translation": translation,
        "translation_name": translation.upper(),
        "verses": verses,
    }


def main() -> None:
    if not KJV.exists():
        sys.exit(f"Missing {KJV}. Download it first (see web/README.md).")
    data = json.loads(KJV.read_text(encoding="utf-8"))
    translation = settings.bible_translation
    db = Database(settings.db_path)
    now = time.time()

    rows: list[tuple[str, str, str, float]] = []
    for book, chapters in data["verses"].items():
        for chapter, verses in chapters.items():
            ordered = [{"verse": int(n), "text": t} for n, t in
                       sorted(verses.items(), key=lambda kv: int(kv[0]))]
            rows.append((translation, f"{book} {chapter}",
                         json.dumps(payload(f"{book} {chapter}", ordered, translation)), now))
            for verse in ordered:
                label = f"{book} {chapter}:{verse['verse']}"
                rows.append((translation, label,
                             json.dumps(payload(label, [verse], translation)), now))

    db.executemany(
        "INSERT OR REPLACE INTO verse_cache (translation, reference, payload, fetched_at)"
        " VALUES (?,?,?,?)", rows)
    print(f"Seeded {len(rows):,} references into {settings.db_path}")


if __name__ == "__main__":
    main()
