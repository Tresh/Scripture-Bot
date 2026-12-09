import { Bible } from "./bible.js";
import { setVerseCounts, SessionDetector } from "./scripture.js";
import { WebSpeechSource, WhisperSource, micStream, tabStream, levelMeter } from "./audio.js";
import { Link } from "./link.js";

const $ = (id) => document.getElementById(id);

const el = {
  sourceGroup: $("source-group"),
  engineGroup: $("engine-group"),
  modeGroup: $("mode-group"),
  sourceHint: $("source-hint"),
  engineHint: $("engine-hint"),
  modeHint: $("mode-hint"),
  modelProgress: $("model-progress"),
  modelProgressFill: $("model-progress-fill"),
  modelStatus: $("model-status"),
  meterFill: $("meter-fill"),
  start: $("start"),
  stop: $("stop"),
  demo: $("demo"),
  status: $("status-line"),
  stats: $("stats"),
  recap: $("recap"),
  transcript: $("transcript"),
  interim: $("interim"),
  verses: $("verses"),
  verseCount: $("verse-count"),
  liveChip: $("live-chip"),
  offlineBadge: $("offline-badge"),
  manualForm: $("manual-form"),
  manualInput: $("manual-input"),
};

const state = {
  bible: null,
  link: new Link(),
  detector: null,
  source: "mic",
  engine: "speech",
  mode: "auto",
  running: false,
  speech: null,
  whisper: null,
  stream: null,
  stopMeter: null,
  segments: [],
  verses: [],
  pending: new Set(),
  lastDetectionMs: 0,
};

const settings = readSettings();

/* ---------------------------------------------------------------- settings */

function readSettings() {
  try {
    return JSON.parse(localStorage.getItem("scripture:settings") || "{}");
  } catch {
    return {};
  }
}

function saveSettings() {
  try {
    localStorage.setItem("scripture:settings", JSON.stringify({
      source: state.source, engine: state.engine, mode: state.mode,
    }));
  } catch { /* private mode */ }
}

function select(group, value, attr) {
  for (const button of group.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset[attr] === value));
  }
}

/* -------------------------------------------------------------------- boot */

async function boot() {
  setStatus("Loading the offline Bible…");
  const response = await fetch("data/kjv.json");
  state.bible = new Bible(await response.json());
  setVerseCounts(state.bible.counts());
  state.detector = new SessionDetector({ now: () => Date.now() });

  state.source = settings.source || "mic";
  state.engine = settings.engine || "speech";
  state.mode = settings.mode || "auto";
  applySelection();

  const server = await state.link.probe();
  el.offlineBadge.textContent = server ? "offline + local server" : "100% offline";
  el.offlineBadge.title = server
    ? "Verses are also sent to the local server so an OBS browser source can read them"
    : "No server. BroadcastChannel only reaches tabs in this browser";

  if (!WebSpeechSource.supported) {
    el.engineGroup.querySelector('[data-engine="speech"]').disabled = true;
    if (state.engine === "speech") { state.engine = "whisper"; applySelection(); }
  }
  setStatus("Idle.");
}

function applySelection() {
  select(el.sourceGroup, state.source, "source");
  select(el.engineGroup, state.engine, "engine");
  select(el.modeGroup, state.mode, "mode");

  el.sourceHint.textContent = {
    mic: "Uses the room mic. For clean audio, share the Zoom tab or route the soundboard into a virtual cable.",
    tab: "Shares a tab's audio — pick the Zoom/Meet/Teams tab and tick “Share tab audio”.",
    manual: "No audio capture. Type transcript lines below, or replay the sample sermon.",
  }[state.source];

  el.engineHint.textContent = {
    speech: "Instant, needs internet. Chrome and Edge only.",
    whisper: "Runs Whisper on this computer. One-time model download, then works with the Wi-Fi off.",
  }[state.engine];

  el.modeHint.textContent = state.mode === "auto"
    ? "Verses go on screen the moment they are detected."
    : "Nothing reaches the screen until you click Show on overlay.";
}

el.sourceGroup.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-source]");
  if (!button || state.running) return;
  state.source = button.dataset.source;
  applySelection();
  saveSettings();
});

el.engineGroup.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-engine]");
  if (!button || button.disabled || state.running) return;
  state.engine = button.dataset.engine;
  applySelection();
  saveSettings();
});

el.modeGroup.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-mode]");
  if (!button) return;
  state.mode = button.dataset.mode;
  applySelection();
  saveSettings();
  if (state.mode === "auto") flushPending();
});

/* ------------------------------------------------------------------ audio */

async function start() {
  if (state.running) return;
  try {
    if (state.source !== "manual") {
      el.start.disabled = true;
      setStatus(state.source === "tab" ? "Waiting for you to pick a tab…" : "Waiting for microphone permission…");
      state.stream = state.source === "tab" ? await tabStream() : await micStream();
      state.stopMeter = levelMeter(state.stream, (level) => {
        el.meterFill.style.width = `${Math.round(level * 100)}%`;
      });
    }

    const onText = (text, { final }) => {
      if (!final) { el.interim.textContent = text; return; }
      el.interim.textContent = "";
      onChunk(text);
    };
    const onStatus = (status) => {
      setStatus(status === "listening" ? "Listening." : `${status}…`);
      el.liveChip.textContent = status;
    };

    if (state.source !== "manual") {
      if (state.engine === "whisper") {
        state.whisper = new WhisperSource({
          stream: state.stream,
          onText,
          onStatus,
          onProgress: showProgress,
          onError: (error) => setStatus(error.message, true),
        });
        await state.whisper.start();
      } else {
        state.speech = new WebSpeechSource({
          onText,
          onStatus,
          onError: (error) => setStatus(error.message, true),
        });
        state.speech.start();
      }
    }

    state.running = true;
    el.start.disabled = true;
    el.stop.disabled = false;
    el.liveChip.textContent = state.source === "manual" ? "manual" : "listening";
    if (state.source === "manual") setStatus("Manual mode — type below or replay the sample sermon.");
  } catch (error) {
    el.start.disabled = false;
    setStatus(error.message, true);
    teardown();
  }
}

function stop() {
  teardown();
  state.running = false;
  el.start.disabled = false;
  el.stop.disabled = true;
  el.liveChip.textContent = "idle";
  el.meterFill.style.width = "0%";
  setStatus("Stopped.");
}

function teardown() {
  state.speech?.stop();
  state.whisper?.stop();
  state.speech = null;
  state.whisper = null;
  state.stopMeter?.();
  state.stopMeter = null;
  state.stream?.getTracks().forEach((track) => track.stop());
  state.stream = null;
}

el.start.addEventListener("click", start);
el.stop.addEventListener("click", stop);

/* ------------------------------------------------------------- transcript */

function onChunk(text, { speaker = "Speaker" } = {}) {
  const started = performance.now();
  addSegment(speaker, text);
  const refs = state.detector.feed(text);
  state.lastDetectionMs = Math.round(performance.now() - started);
  for (const ref of refs) showReference(ref, speaker);
  updateStats();
}

function addSegment(speaker, text) {
  state.segments.push({ speaker, text, at: Date.now() });
  el.transcript.querySelector(".empty")?.remove();
  const row = document.createElement("div");
  row.className = "segment";
  const who = document.createElement("span");
  who.className = "speaker";
  who.textContent = speaker;
  const body = document.createElement("p");
  body.textContent = text;
  row.append(who, body);
  el.transcript.append(row);
  el.transcript.scrollTop = el.transcript.scrollHeight;
}

function showReference(ref, speaker) {
  const verse = state.bible.lookup(ref);
  if (!verse) return;
  const entry = {
    ...verse,
    translation: "KJV",
    speaker,
    at: Date.now(),
    onOverlay: false,
    id: `${verse.reference}-${Date.now()}`,
  };
  state.verses.unshift(entry);
  renderVerse(entry);
  if (state.mode === "auto") broadcast(entry);
  else state.pending.add(entry.id);
  updateStats();
}

/* ------------------------------------------------------------------ verses */

function renderVerse(entry) {
  el.verses.querySelector(".empty")?.remove();
  const card = document.createElement("article");
  card.className = "verse";
  card.dataset.id = entry.id;

  const head = document.createElement("header");
  const ref = document.createElement("h3");
  ref.textContent = entry.reference;
  const tag = document.createElement("span");
  tag.className = "tag";
  tag.textContent = entry.kind === "chapter" ? "whole chapter" : entry.translation;
  head.append(ref, tag);

  const body = document.createElement("p");
  body.className = "verse-text";
  const limit = 420;
  body.textContent = entry.text.length > limit ? `${entry.text.slice(0, limit).replace(/\s+\S*$/, "")}…` : entry.text;
  if (entry.text.length > limit) {
    const more = document.createElement("button");
    more.className = "link inline";
    more.textContent = "Show all";
    more.addEventListener("click", () => {
      const open = more.dataset.open === "1";
      body.textContent = open ? `${entry.text.slice(0, limit).replace(/\s+\S*$/, "")}…` : entry.text;
      more.textContent = open ? "Show all" : "Show less";
      more.dataset.open = open ? "0" : "1";
    });
    body.append(" ", more);
  }

  const actions = document.createElement("div");
  actions.className = "verse-actions";
  const show = document.createElement("button");
  show.className = "primary small";
  show.textContent = "Show on overlay";
  show.addEventListener("click", () => {
    state.pending.delete(entry.id);
    broadcast(entry);
  });
  const dismiss = document.createElement("button");
  dismiss.className = "secondary small";
  dismiss.textContent = "Dismiss";
  dismiss.addEventListener("click", () => {
    state.pending.delete(entry.id);
    card.remove();
    updateStats();
  });
  const badge = document.createElement("span");
  badge.className = "tag live";
  badge.textContent = "on overlay";
  badge.hidden = true;
  actions.append(show, dismiss, badge);

  card.append(head, body, actions);
  el.verses.prepend(card);
  if (state.mode === "auto") show.hidden = true;
}

function broadcast(entry) {
  entry.onOverlay = true;
  state.link.publish({
    reference: entry.reference,
    text: entry.text,
    translation: entry.translation,
    kind: entry.kind,
    at: entry.at,
  });
  const card = el.verses.querySelector(`[data-id="${CSS.escape(entry.id)}"]`);
  if (card) {
    card.classList.add("live");
    card.querySelector(".tag.live").hidden = false;
    const show = card.querySelector("button.primary");
    if (show) show.hidden = true;
  }
}

function flushPending() {
  for (const entry of state.verses) {
    if (state.pending.has(entry.id)) { state.pending.delete(entry.id); broadcast(entry); }
  }
}

/* -------------------------------------------------------------------- misc */

function setStatus(text, isError = false) {
  el.status.textContent = text;
  el.status.classList.toggle("error", isError);
}

function showProgress({ file, percent }) {
  el.modelProgress.hidden = false;
  el.modelProgressFill.style.width = `${percent}%`;
  el.modelStatus.textContent = `Downloading ${file} — ${percent}%`;
  if (percent >= 100) {
    el.modelStatus.textContent = "Model ready. It is cached for offline use.";
    el.modelProgress.hidden = true;
  }
}

function updateStats() {
  el.verseCount.textContent = String(state.verses.length);
  el.stats.textContent = state.verses.length === 0
    ? "No verses yet."
    : `${state.verses.length} verse${state.verses.length === 1 ? "" : "s"} · ${state.segments.length} transcript lines · ${state.lastDetectionMs} ms to detect`;
}

el.manualForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = el.manualInput.value.trim();
  if (!text) return;
  el.manualInput.value = "";
  if (!state.running) {
    state.running = true;
    el.start.disabled = true;
    el.stop.disabled = false;
    el.liveChip.textContent = "manual";
  }
  onChunk(text, { speaker: "Operator" });
});

el.recap.addEventListener("click", () => {
  const lines = [
    `# Scripture recap`,
    ``,
    `*${new Date().toLocaleString()}* · ${state.verses.length} reference(s) · KJV`,
    ``,
    `## Scripture referenced`,
    ``,
  ];
  for (const verse of [...state.verses].reverse()) {
    lines.push(`### ${verse.reference} (KJV)`, ``, `> ${verse.text}`, ``);
  }
  lines.push(`## Transcript`, ``);
  for (const segment of state.segments) lines.push(`**${segment.speaker}:** ${segment.text}`, ``);
  const blob = new Blob([lines.join("\n")], { type: "text/markdown" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `scripture-recap-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.md`;
  link.click();
  URL.revokeObjectURL(link.href);
});

/* ------------------------------------------------------------ sample sermon */

const SAMPLE = [
  ["Pastor Daniel", "Good morning, church. Let's open our Bibles together this morning."],
  ["Pastor Daniel", "Turn with me to Romans chapter eight, verse twenty eight."],
  ["Pastor Daniel", "And we know that all things work together for good to them that love God."],
  ["Pastor Daniel", "Now look down at verse thirty one."],
  ["Pastor Daniel", "If God be for us, who can be against us?"],
  ["Pastor Daniel", "Before we go further, hear this promise from John three sixteen."],
  ["Pastor Daniel", "For God so loved the world that he gave his only begotten Son."],
  ["Pastor Daniel", "Some of you are carrying something heavy this morning, and no one sees it."],
  ["Pastor Daniel", "Mark 2 events happened in your life this week, but God was not surprised."],
  ["Congregation", "The Lord is my shepherd, I shall not want."],
  ["Pastor Daniel", "Read Psalm twenty three with me, church."],
  ["Pastor Daniel", "Now listen to First Corinthians thirteen, four through seven."],
  ["Pastor Daniel", "In the book of Ephesians two, Paul tells us we are saved by grace."],
  ["Pastor Daniel", "Lamentations three twenty two through twenty three says his mercies are new."],
  ["Pastor Daniel", "Write down Philippians four, six and seven. Be anxious for nothing."],
  ["Pastor Daniel", "Psalm one hundred nineteen verse one oh five, thy word is a lamp."],
  ["Pastor Daniel", "Church, take these verses home with you this week. God bless you."],
];

let demoTimer = 0;

el.demo.addEventListener("click", () => {
  clearTimeout(demoTimer);
  if (!state.running) {
    state.running = true;
    el.start.disabled = true;
    el.stop.disabled = false;
    el.liveChip.textContent = "demo";
  }
  state.detector.reset();
  let index = 0;
  const tick = () => {
    if (!state.running) return;
    if (index >= SAMPLE.length) { setStatus("Sample sermon finished."); return; }
    const [speaker, text] = SAMPLE[index];
    index += 1;
    onChunk(text, { speaker });
    demoTimer = setTimeout(tick, 1800);
  };
  setStatus("Replaying the sample sermon…");
  tick();
});

boot().catch((error) => setStatus(`Startup failed: ${error.message}`, true));
