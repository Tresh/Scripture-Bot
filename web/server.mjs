#!/usr/bin/env node
/**
 * Optional. The app works with any static file server; this one also relays
 * verses to an OBS browser source over Server-Sent Events, which is the only
 * case BroadcastChannel cannot cover (OBS runs its own browser process).
 *
 *   node web/server.mjs          # http://localhost:8000
 *   node web/server.mjs 8080
 */
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.argv[2] || process.env.PORT || 8000);
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

let current = null;
const clients = new Set();

const broadcast = () => {
  const payload = `data: ${JSON.stringify(current)}\n\n`;
  for (const client of clients) {
    try { client.write(payload); } catch { clients.delete(client); }
  }
};

const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

const readBody = (req) => new Promise((done) => {
  let raw = "";
  req.on("data", (chunk) => { raw += chunk; });
  req.on("end", () => {
    try { done(JSON.parse(raw || "null")); } catch { done(null); }
  });
});

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === "/api/health") return json(res, 200, { ok: true });

  if (url.pathname === "/api/verse") {
    if (req.method === "POST") {
      const verse = await readBody(req);
      if (!verse?.reference) return json(res, 400, { error: "reference required" });
      current = verse;
      broadcast();
      return json(res, 200, { ok: true });
    }
    if (req.method === "DELETE") {
      current = null;
      broadcast();
      return json(res, 200, { ok: true });
    }
    return json(res, 200, current);
  }

  if (url.pathname === "/api/stream") {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      connection: "keep-alive",
    });
    res.write(`data: ${JSON.stringify(current)}\n\n`);
    clients.add(res);
    req.on("close", () => clients.delete(res));
    return;
  }

  const relative = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
  const file = resolve(join(ROOT, relative));
  if (!file.startsWith(ROOT.endsWith(sep) ? ROOT : ROOT + sep)) {
    res.writeHead(403).end("Forbidden");
    return;
  }

  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error("not a file");
    const body = await readFile(file);
    res.writeHead(200, {
      "content-type": TYPES[extname(file)] || "application/octet-stream",
      "content-length": body.length,
      "cache-control": "no-cache",
    });
    res.end(body);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
  }
});

server.listen(PORT, () => {
  console.log(`Scripture Bot on http://localhost:${PORT}`);
});
