/**
 * Whisper runs here, off the UI thread. The model is fetched once and then
 * served from the browser cache, so the page keeps working with the Wi-Fi off.
 */
import { pipeline, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.5/+esm";

env.allowLocalModels = false;
env.useBrowserCache = true;

let transcriber = null;
const queue = [];
let busy = false;

self.onmessage = async ({ data }) => {
  if (data.type === "init") {
    try {
      transcriber = await pipeline("automatic-speech-recognition", data.model || "Xenova/whisper-tiny.en", {
        dtype: "q8",
        progress_callback: (info) => {
          if (info.status === "progress" && info.file) {
            self.postMessage({ type: "progress", file: info.file, percent: Math.round(info.progress || 0) });
          }
        },
      });
      self.postMessage({ type: "ready" });
    } catch (error) {
      self.postMessage({ type: "error", message: `Model failed to load: ${error.message}` });
    }
    return;
  }

  if (data.type === "audio") {
    queue.push(data.audio);
    drain();
  }
};

async function drain() {
  if (busy || !transcriber) return;
  busy = true;
  while (queue.length) {
    const audio = queue.shift();
    try {
      // whisper-tiny.en is English-only: passing language/task is an error in v3.
      const output = await transcriber(audio);
      self.postMessage({ type: "text", text: output.text || "" });
    } catch (error) {
      self.postMessage({ type: "error", message: error.message });
    }
  }
  busy = false;
}
