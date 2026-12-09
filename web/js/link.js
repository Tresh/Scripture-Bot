/**
 * Carries a verse from the dashboard to the overlay.
 *
 *  - BroadcastChannel: instant, same browser, no network (dashboard tab -> overlay tab)
 *  - localStorage: restores the last verse if the overlay tab is reloaded
 *  - fetch to the optional local server: lets an OBS browser source (a separate
 *    process, so BroadcastChannel cannot reach it) show the same verse
 */
const CHANNEL = "scripture-bot";
const STORE = "scripture:current";

export class Link {
  constructor() {
    this.channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(CHANNEL) : null;
    this.server = false;
  }

  /** Detect the optional zero-dependency server (web/server.mjs). */
  async probe() {
    try {
      const response = await fetch("api/health", { cache: "no-store" });
      this.server = response.ok;
    } catch {
      this.server = false;
    }
    return this.server;
  }

  publish(verse) {
    this.channel?.postMessage({ type: "verse", verse });
    this.#store(verse);
    if (this.server) {
      fetch("api/verse", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(verse),
      }).catch(() => {});
    }
  }

  clear() {
    this.channel?.postMessage({ type: "clear" });
    try { localStorage.removeItem(STORE); } catch { /* private mode */ }
    if (this.server) fetch("api/verse", { method: "DELETE" }).catch(() => {});
  }

  /** Subscribe to verses from any source. Returns an unsubscribe function. */
  subscribe(onVerse, onClear = () => {}) {
    const handle = (verse) => (verse ? onVerse(verse) : onClear());
    this.channel?.addEventListener("message", (event) => {
      if (event.data?.type === "verse") handle(event.data.verse);
      if (event.data?.type === "clear") handle(null);
    });
    window.addEventListener("storage", (event) => {
      if (event.key !== STORE) return;
      handle(event.newValue ? JSON.parse(event.newValue) : null);
    });
    if (this.server && typeof EventSource === "function") {
      const events = new EventSource("api/stream");
      events.onmessage = (event) => handle(JSON.parse(event.data || "null"));
    }
    return () => this.channel?.close();
  }

  /** Last verse, so a reloaded overlay is not blank mid-service. */
  last() {
    try {
      const raw = localStorage.getItem(STORE);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  #store(verse) {
    try { localStorage.setItem(STORE, JSON.stringify(verse)); } catch { /* private mode */ }
  }
}
