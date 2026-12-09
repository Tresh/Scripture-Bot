# AGENTS.md

Repository notes for future agent sessions.

## What this is
Church scripture bot. Two modes share one detection engine:

- `web/` — free browser app. Captures mic / tab audio, transcribes with the Web
  Speech API or Whisper (Transformers.js, in a worker), detects references, looks up
  the bundled KJV, and broadcasts to a dashboard + transparent OBS overlay.
- `app/` — FastAPI + Recall.ai bot that joins Zoom/Meet/Teams/Webex, posts verses to
  meeting chat, and serves its own dashboard/overlay.

## Commands
- Browser app: `node web/server.mjs` (port 8000; any static server works)
- JS tests: `node --test web/tests/*.test.mjs`
- Python app: `uvicorn app.main:app --reload --port 8000`
- Python tests: `pytest -q` (API tests need network for bible-api.com)
- Seed verse cache: `python scripts/seed_verse_cache.py`
- Demo needs no keys; `RECALL_API_KEY` + `PUBLIC_BASE_URL` enable live bots.

## Conventions
- No build step anywhere: plain HTML/CSS/ES modules, no bundler, no npm install.
- `web/js/scripture.js` and `app/scripture.py` are deliberate ports. Change both and
  add the same case to `web/tests/scripture.test.mjs` and `tests/test_scripture.py`.
- Both detectors return references only; they never touch the network.
- Transcript sources converge on `Pipeline.ingest()` (Python) and
  `SessionDetector.feed()` (JS). Keep it that way.
- Verse text is cached in the `verse_cache` table; do not bypass `BibleClient.lookup`.
- `app/bible_counts.json` / `web/data/kjv.json` are generated from the public KJV
  dataset (aruljohn/Bible-kjv). Regenerate rather than hand-editing.

## Detection gotchas (learned the hard way)
- Number words must not be summed across independent numbers: "three sixteen" is
  3 then 16, not 19. See `_number_at`.
- Ordinals ("first Corinthians") are rewritten before matching; the original text is
  never modified.
- Single-chapter books: "Jude 3" means chapter 1 verse 3.
- Bare chapter references need a cue word; otherwise "mark 2" and "no one" fire.
- Multi-word book aliases must stay comma-separated in `_RAW_BOOKS`; splitting on
  whitespace once produced an "of" alias that matched everything.
- An invalid verse ("Romans 8:99") must not fall back to the whole chapter. Both
  engines record the rejected span and skip chapter matches overlapping it.
- `SessionDetector.feed()` re-detects over `tail + chunk`, so filter results by span
  (`end > tail.length`) rather than by reference string — otherwise a genuinely
  repeated verse is dropped. Pass `dedupe: false` and let the cooldown handle repeats.
- That span filter must still keep references that were never reported (a
  chapter-only hit deferred from the previous chunk), hence the `!this.seen.has(...)`
  clause.

## Browser app gotchas
- Web Speech API: Chrome-only, needs https or localhost, and `onend` fires after a
  pause — the source restarts itself unless `stopping`.
- Transformers.js: `whisper-tiny.en` is English-only, so do not pass
  `{ language, task }` to the pipeline (v3 throws). Pass nothing.
- `getDisplayMedia` needs `video: true` in Chrome even for audio-only; the video track
  is kept but never attached, and stopped with the rest.
- Overlay sync: BroadcastChannel + localStorage for same-browser tabs, SSE from
  `web/server.mjs` for OBS (a separate process). `link.js` handles all three.
