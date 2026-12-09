const $ = (id) => document.getElementById(id);
const el = {
  form: $("start-form"), startBtn: $("start-btn"), urlField: $("url-field"),
  meetingUrl: $("meeting-url"), title: $("title"), translation: $("translation"),
  autoPost: $("auto-post"), modeHint: $("mode-hint"), health: $("health"),
  sessions: $("sessions"), liveTitle: $("live-title"), liveSub: $("live-sub"),
  statusPill: $("status-pill"), transcript: $("transcript"), verses: $("verses"),
  endBtn: $("end-btn"), recapLink: $("recap-link"),
};

let provider = "demo";
let current = null;
let stream = null;
const seenVerses = new Set();
let hasLines = false;

const STATUS_TEXT = {
  pending: "starting", joining: "joining call", live: "live",
  ended: "ended", error: "error", idle: "idle",
};

function setStatus(status) {
  el.statusPill.textContent = STATUS_TEXT[status] || status || "idle";
  el.statusPill.className = "pill " + (
    status === "live" ? "pill-live" : status === "error" ? "pill-error" : "pill-muted");
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) throw new Error((await res.text()) || res.statusText);
  return res.json();
}

/* --- mode toggle --- */
document.querySelectorAll(".seg").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".seg").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    provider = btn.dataset.provider;
    el.urlField.hidden = provider !== "recall";
    el.modeHint.textContent = provider === "recall"
      ? "Sends a real bot into the meeting. Requires RECALL_API_KEY and PUBLIC_BASE_URL."
      : "Replays a recorded sermon so you can see the whole flow with no API keys.";
  });
});

/* --- start --- */
el.form.addEventListener("submit", async (e) => {
  e.preventDefault();
  el.startBtn.disabled = true;
  el.startBtn.textContent = "Starting…";
  try {
    const { session } = await api("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        provider,
        meeting_url: el.meetingUrl.value.trim(),
        title: el.title.value.trim(),
        translation: el.translation.value,
        auto_post: el.autoPost.checked,
        start: true,
      }),
    });
    attach(session);
    loadSessions();
  } catch (err) {
    alert("Could not start: " + err.message);
  } finally {
    el.startBtn.disabled = false;
    el.startBtn.textContent = "Start";
  }
});

/* --- attach to a session --- */
async function attach(session) {
  current = session;
  if (stream) { stream.close(); stream = null; }
  seenVerses.clear();
  hasLines = false;
  el.transcript.innerHTML = "";
  el.verses.innerHTML = "";
  el.liveTitle.textContent = session.title;
  el.liveSub.textContent = session.provider === "demo" ? "Demo sermon replay" : session.meeting_url || "";
  el.endBtn.hidden = session.status === "ended";
  el.recapLink.hidden = false;
  el.recapLink.href = `/api/sessions/${session.id}/recap.md`;
  el.recapLink.setAttribute("download", `${session.title || "recap"}.md`);
  setStatus(session.status);

  const data = await api(`/api/sessions/${session.id}`);
  data.segments.forEach(renderSegment);
  data.verses.forEach(renderVerse);

  stream = new EventSource(`/api/sessions/${session.id}/events`);
  stream.onmessage = (msg) => {
    const event = JSON.parse(msg.data);
    if (event.type === "segment") renderSegment(event.segment);
    else if (event.type === "verse") renderVerse(event.verse);
    else if (event.type === "status") {
      setStatus(event.status);
      if (event.status === "ended") { el.endBtn.hidden = true; loadSessions(); }
    } else if (event.type === "session") setStatus(event.session.status);
  };
}

function renderSegment(seg) {
  if (!hasLines) { el.transcript.innerHTML = ""; hasLines = true; }
  const line = document.createElement("div");
  line.className = "line";
  const who = document.createElement("span");
  who.className = "who";
  who.textContent = seg.speaker || "Speaker";
  const said = document.createElement("span");
  said.className = "said";
  said.textContent = seg.text;
  line.append(who, said);
  el.transcript.append(line);
  el.transcript.scrollTop = el.transcript.scrollHeight;
}

function renderVerse(verse) {
  if (seenVerses.has(verse.id)) return;
  seenVerses.add(verse.id);
  if (!el.verses.querySelector(".verse-card")) el.verses.innerHTML = "";

  const card = document.createElement("div");
  card.className = "verse-card";
  const ref = document.createElement("div");
  ref.className = "verse-ref";
  ref.textContent = `${verse.reference} · ${(verse.translation || "").toUpperCase()}`;
  const text = document.createElement("div");
  text.className = "verse-text";
  const full = verse.text || "Verse text unavailable.";
  const LIMIT = 420;
  if (full.length > LIMIT) {
    text.textContent = full.slice(0, LIMIT).replace(/\s+\S*$/, "") + "…";
    const more = document.createElement("button");
    more.className = "link-btn";
    more.textContent = "Show full chapter";
    more.addEventListener("click", () => {
      const expanded = more.dataset.open === "1";
      text.textContent = expanded ? full.slice(0, LIMIT).replace(/\s+\S*$/, "") + "…" : full;
      more.textContent = expanded ? "Show full chapter" : "Show less";
      more.dataset.open = expanded ? "0" : "1";
    });
    text.append(" ", more);
  } else {
    text.textContent = full;
  }
  const meta = document.createElement("div");
  meta.className = "verse-meta";

  if (verse.kind === "chapter") meta.append(tag("whole chapter"));
  if (verse.speaker) meta.append(tag(verse.speaker));
  if (verse.posted) {
    const ok = document.createElement("span");
    ok.className = "posted";
    ok.textContent = "✓ shared in meeting chat";
    meta.append(ok);
  } else if (verse.post_error) {
    const bad = document.createElement("span");
    bad.className = "failed";
    bad.textContent = "chat post failed";
    bad.title = verse.post_error;
    meta.append(bad);
  }

  card.append(ref, text, meta);
  el.verses.prepend(card);
}

function tag(label) {
  const span = document.createElement("span");
  span.className = "tag";
  span.textContent = label;
  return span;
}

/* --- end --- */
el.endBtn.addEventListener("click", async () => {
  if (!current) return;
  await api(`/api/sessions/${current.id}/end`, { method: "POST" });
  el.endBtn.hidden = true;
  setStatus("ended");
  loadSessions();
});

/* --- session list --- */
async function loadSessions() {
  const { sessions } = await api("/api/sessions");
  if (!sessions.length) { el.sessions.innerHTML = '<p class="muted">No sessions yet.</p>'; return; }
  el.sessions.innerHTML = "";
  sessions.forEach((s) => {
    const btn = document.createElement("button");
    btn.className = "session-item";
    const when = new Date(s.created_at * 1000).toLocaleString();
    btn.innerHTML = `<strong>${escapeHtml(s.title)}</strong>
      <span class="meta">${when} · ${s.verse_count} verse(s) · ${s.status}</span>`;
    btn.addEventListener("click", () => attach(s));
    el.sessions.append(btn);
  });
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* --- boot --- */
(async () => {
  try {
    const h = await api("/api/health");
    el.health.textContent = h.recall_configured ? "Recall connected" : "Demo mode";
    el.health.className = "pill " + (h.recall_configured ? "pill-ok" : "pill-muted");
  } catch { el.health.textContent = "offline"; }
  loadSessions();
})();
