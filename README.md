# Scripture Bot

Listens to a church service, notices when a Bible verse is mentioned, and puts the
verse on screen — the way Fireflies and tl;dv join a call and take notes, except this
one is built for preaching: it recognises references however they are spoken and
shows the actual verse text.

There are two ways to run it. The first costs nothing and needs no accounts.

| | Browser app (`web/`) | Recall.ai bot (`app/`) |
| --- | --- | --- |
| Cost | $0, no keys, no accounts | ~$0.50/hour (5 free hours) |
| How it hears the service | your microphone, a shared tab, or the soundboard feed | joins Zoom / Meet / Teams / Webex as a participant |
| Speech to text | Chrome/Edge built-in recogniser, or Whisper running locally | Recall's transcription |
| Where it runs | the media-booth PC that already runs OBS | any server, publicly reachable |
| Verse text | bundled KJV, offline | bible-api.com, cached in SQLite |
| Also does | dashboard, OBS overlay, Markdown recap | meeting chat posts, webhooks, API |

Both share the same detection engine, ported twice (Python and JavaScript) with the
same test cases on each side.

## Mode A — browser app (free, no keys)

```bash
node web/server.mjs          # http://localhost:8000
```

Any static file server works (`python3 -m http.server` also does); `web/server.mjs`
adds nothing except an SSE relay so an OBS browser source, which runs in its own
browser process, can receive verses. Open the page in **Chrome or Edge**.

1. Pick an audio source — **Mic**, **Tab audio** (share the Zoom tab and tick
   "Share tab audio"), or **Manual**.
2. Pick a recogniser — **Browser** (instant, needs internet) or **Whisper**
   (downloads a ~40 MB model once, then works with the Wi-Fi off).
3. Press **Start listening**. Verses appear as they are spoken.
4. Press **Open overlay** and add `overlay.html` to OBS as a browser source
   (1920×1080, transparent). `?ref=John 3:16` previews a single verse.

**Broadcast** mode is either *Auto* (a verse is on screen the moment it is detected)
or *Approve first* (the operator clicks *Show on overlay* — the safe choice in a
service). **Download recap** produces a Markdown file with every verse and the whole
transcript.

The whole KJV (31,102 verses, 4.2 MB of JSON) ships in `web/data/kjv.json`, so lookups
are instant and offline. Replay the built-in sample sermon to see the detector work
without any audio at all.

### Audio that actually sounds good

The microphone hears the room, the PA and the congregation. Better options, in order:

1. **Tab audio** — share the Zoom/Meet tab with "Share tab audio" ticked. This is the
   clean mix the preacher's mic is already going into.
2. **Virtual cable** — route the soundboard output to a loopback device (BlackHole on
   macOS, VB-Cable on Windows) and select it as the microphone.
3. **Room mic** — works, but expect more mis-hearings; the fuzzy matching is there
   for exactly this.

### Why there is no $0 bot that joins a Zoom call by itself

Joining a meeting as a participant without Recall.ai means shipping the Zoom Meeting
SDK (partner approval), the Google Meet Media API (limited access), or a Teams bot
(Azure registration) — weeks of work per platform, each with its own review process.
Recall.ai exists precisely to hide that. If you need a bot in the call rather than a
laptop in the booth, Mode B is the honest answer, and it is the same detection engine.

## Mode B — Recall.ai bot joins the call

```bash
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

Open http://localhost:8000, leave the mode on **Demo sermon**, press **Start**. Then:

1. Create an account at [recall.ai](https://www.recall.ai) and copy an API key.
2. Expose the app publicly so Recall can reach the webhook: `ngrok http 8000`.
3. Copy `.env.example` to `.env` and set `RECALL_API_KEY` and `PUBLIC_BASE_URL`.
4. Restart, choose **Live meeting**, paste the meeting link, press Start. Admit the
   bot when Zoom asks; detected verses are posted in the meeting chat.

Optional, to keep verse text fully offline:

```bash
python scripts/seed_verse_cache.py   # 32k references from web/data/kjv.json
```

## How detection works

Preachers say references three ways, and all three are handled:

| Spoken | Detected |
| --- | --- |
| "Romans 8:28" | `Romans 8:28` |
| "Romans chapter eight verse twenty eight" | `Romans 8:28` |
| "John three sixteen" | `John 3:16` |
| "First Corinthians thirteen four through seven" | `1 Corinthians 13:4-7` |
| "Psalm 23 verses 1 to 5" | `Psalms 23:1-5` |
| "turn with me to Ephesians two" | `Ephesians 2` |
| "Psalm one hundred nineteen verse one oh five" | `Psalms 119:105` |

Ranges work in every form (`1-5`, `1 to 5`, `1 through 5`, `one through five`).
A reference split across two caption segments — "...turn with me to John three" /
"sixteen, for God so loved..." — is caught by re-checking the previous segment's
tail, and chapter-only hits at a segment boundary wait one segment so they are not
posted as half a reference. "Now look down at verse thirty one" continues in the
chapter that was last read.

Pipeline (`app/scripture.py`, mirrored in `web/js/scripture.js`):

1. A **matching copy** of the transcript is normalised — ordinals (`first` → `1`),
   number words (`twenty three` → `23`, `one oh five` → `105`) — while the original
   text stays untouched for display.
2. Strict patterns match written (`3:16`), spoken (`3 16`), and chapter-only forms.
3. Every candidate is validated against **exact KJV chapter and verse counts**, so
   `Jude 99` or `Genesis 51:1` can never appear, and a bad verse (`Romans 8:99`)
   does not degrade into a whole-chapter reference.
4. Bare chapter references ("Romans 8") need a cue — "turn to", "open to",
   "tells us", "in the book of" — because `mark 2`, `no one`, and `job 3` are
   ordinary English.

A per-session cooldown (`VERSE_COOLDOWN_SECONDS`, default 90s) stops the same verse
being reposted every time the preacher repeats it.

## Layout

```
web/                      free browser app
  index.html              dashboard: audio, recogniser, transcript, verses
  overlay.html            transparent OBS overlay
  js/app.js               wiring
  js/audio.js             mic / tab capture, level meter, both recognisers
  js/whisper-worker.js    Transformers.js Whisper in a worker
  js/scripture.js         detection engine (JS port) + session state
  js/bible.js             KJV lookup
  js/link.js              BroadcastChannel + localStorage + SSE to the overlay
  data/kjv.json           the whole KJV
  tests/                  node --test
  server.mjs              optional static server + SSE relay

app/
  main.py         FastAPI routes, SSE, Recall webhook
  pipeline.py     transcript → detect → look up → post → broadcast
  scripture.py    reference detection (Python)
  bible.py        verse lookup + SQLite cache
  db.py           sessions / segments / verses / cache
  events.py       in-process pub/sub for SSE
  providers/
    recall.py     real bot: create bot, send chat, webhook signatures
    simulator.py  demo sermon replay
  static/         dashboard + OBS overlay for Mode B
tests/            detection cases and end-to-end API tests
scripts/          seed_verse_cache.py
```

## API (Mode B)

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/sessions` | create + start a session (`provider`: `demo` or `recall`) |
| POST | `/api/sessions/{id}/transcript` | feed text manually or from another caption source |
| GET | `/api/sessions/{id}/events` | SSE stream of segments and verses |
| GET | `/api/overlay/events` | SSE stream for the overlay (all sessions) |
| GET | `/api/sessions/{id}/recap.md` | transcript + scripture recap as Markdown |
| POST | `/api/detect` | debug: text → references |
| GET | `/api/verse?ref=John 3:16` | verse text |
| POST | `/webhooks/recall` | Recall transcript/status events (Svix-verified) |

## Tests

```bash
pytest -q                              # Python: detection + API
node --test web/tests/*.test.mjs       # JavaScript: the same detection cases
```

Detection tests are pure and offline. API tests hit the real bible-api.com.

## Notes and limits

- The browser recogniser (Web Speech API) needs internet and Chrome/Edge. It is free,
  but its accuracy on names and numbers is mediocre — which is what the fuzzy
  matching is for. Whisper tiny runs offline and handles numbers better, at the cost
  of CPU and ~1–3 s of latency per phrase.
- bible-api.com serves public-domain translations only (KJV, WEB, ASV, BBE...).
  Copyrighted translations (NIV, ESV, NKJV) need a licensed API such as API.Bible.
- Verse text is cached forever in SQLite, so repeated lookups cost nothing.
- Detection is heuristic. Chapter-only references are deliberately conservative;
  set `DETECT_CHAPTER_ONLY=false` to disable them entirely.
- Recall bills roughly $0.50/hour plus transcription. Alternatives with the same
  shape: MeetingBaaS, Attendee.dev (self-hosted).
