/**
 * Audio capture and speech-to-text, entirely in the browser.
 *
 * Two engines, same output: a stream of transcript chunks.
 *   WebSpeechSource  - Chrome/Edge built-in recogniser, instant, needs internet
 *   WhisperSource    - Transformers.js Whisper in a worker, fully offline after
 *                      the one-time model download
 *
 * Audio can come from the microphone or from a tab / system audio device, which
 * is how you get the clean soundboard feed instead of room echo.
 */

export async function micStream() {
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true },
  });
}

export async function tabStream() {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    systemAudio: "include",
    selfBrowserSurface: "exclude",
  });
  if (stream.getAudioTracks().length === 0) {
    stream.getTracks().forEach((track) => track.stop());
    throw new Error("No audio in that share. Pick the Zoom/Meet tab and tick “Share tab audio”.");
  }
  return stream;
}

/** Simple RMS meter so the operator can see audio is actually arriving. */
export function levelMeter(stream, onLevel) {
  const ctx = new AudioContext();
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  const data = new Float32Array(analyser.fftSize);
  let raf = 0;
  const tick = () => {
    analyser.getFloatTimeDomainData(data);
    let sum = 0;
    for (const value of data) sum += value * value;
    onLevel(Math.min(1, Math.sqrt(sum / data.length) * 6));
    raf = requestAnimationFrame(tick);
  };
  tick();
  return () => {
    cancelAnimationFrame(raf);
    source.disconnect();
    ctx.close();
  };
}

const isSecure = () => window.isSecureContext || location.hostname === "localhost";

export class WebSpeechSource {
  constructor({ lang = "en-US", onText, onStatus, onError } = {}) {
    this.lang = lang;
    this.onText = onText;
    this.onStatus = onStatus || (() => {});
    this.onError = onError || (() => {});
    this.recognition = null;
    this.stopping = false;
    this.restartTimer = 0;
  }

  static get supported() {
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  start() {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) throw new Error("This browser has no speech recognition. Use Chrome or Edge.");
    if (!isSecure()) throw new Error("Speech recognition needs https:// or localhost.");

    this.stopping = false;
    const recognition = new Recognition();
    recognition.lang = this.lang;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const text = result[0].transcript.trim();
        if (!text) continue;
        this.onText(text, { final: result.isFinal });
      }
    };

    recognition.onerror = (event) => {
      if (event.error === "no-speech" || event.error === "aborted") return;
      if (event.error === "not-allowed") {
        this.stopping = true;
        this.onError(new Error("Microphone permission was denied."));
        return;
      }
      this.onError(new Error(`Speech recognition error: ${event.error}`));
    };

    // Chrome ends the session after a pause; restart it unless we stopped.
    recognition.onend = () => {
      if (this.stopping) return;
      this.onStatus("restarting");
      this.restartTimer = setTimeout(() => {
        try { recognition.start(); this.onStatus("listening"); } catch { /* already running */ }
      }, 250);
    };

    recognition.start();
    this.recognition = recognition;
    this.onStatus("listening");
  }

  stop() {
    this.stopping = true;
    clearTimeout(this.restartTimer);
    try { this.recognition?.stop(); } catch { /* already stopped */ }
    this.recognition = null;
  }
}

/**
 * Whisper in a module worker. Audio is buffered while someone is speaking and
 * transcribed a phrase at a time, which is what keeps it fast on CPU.
 */
export class WhisperSource {
  constructor({ stream, onText, onStatus, onProgress, onError, model = "Xenova/whisper-tiny.en" } = {}) {
    this.stream = stream;
    this.onText = onText;
    this.onStatus = onStatus || (() => {});
    this.onProgress = onProgress || (() => {});
    this.onError = onError || (() => {});
    this.model = model;
    this.worker = null;
    this.ctx = null;
    this.node = null;
    this.ready = false;
    this.stopping = false;
  }

  async start() {
    this.worker = new Worker(new URL("./whisper-worker.js", import.meta.url), { type: "module" });
    this.worker.onmessage = ({ data }) => this.#handle(data);
    this.worker.postMessage({ type: "init", model: this.model });
    this.onStatus("loading model");
    this.#capture();
  }

  #handle(msg) {
    if (msg.type === "progress") this.onProgress(msg);
    else if (msg.type === "ready") { this.ready = true; this.onStatus("listening"); }
    else if (msg.type === "text") {
      const text = (msg.text || "").trim();
      if (text) this.onText(text, { final: true });
    } else if (msg.type === "error") this.onError(new Error(msg.message));
  }

  #capture() {
    this.ctx = new AudioContext({ sampleRate: 16000 });
    const source = this.ctx.createMediaStreamSource(this.stream);
    const node = this.ctx.createScriptProcessor(4096, 1, 1);
    const rate = this.ctx.sampleRate;

    let buffer = [];
    let buffered = 0;
    let speechRun = 0;
    let silenceRun = 0;

    node.onaudioprocess = (event) => {
      if (this.stopping || !this.ready) return;
      const input = event.inputBuffer.getChannelData(0);
      let sum = 0;
      for (const value of input) sum += value * value;
      const rms = Math.sqrt(sum / input.length);

      const block = new Float32Array(input);
      buffer.push(block);
      buffered += block.length;

      if (rms > 0.008) { speechRun += block.length; silenceRun = 0; }
      else { silenceRun += block.length; }

      const longEnough = buffered / rate > 1.2;
      const pause = silenceRun / rate > 0.7 && speechRun / rate > 0.3;
      const tooLong = buffered / rate > 12;

      if (longEnough && (pause || tooLong)) {
        const audio = new Float32Array(buffered);
        let offset = 0;
        for (const chunk of buffer) { audio.set(chunk, offset); offset += chunk.length; }
        if (speechRun / rate > 0.3) this.worker.postMessage({ type: "audio", audio }, [audio.buffer]);
        buffer = [];
        buffered = 0;
        speechRun = 0;
        silenceRun = 0;
      }
    };

    source.connect(node);
    node.connect(this.ctx.destination); // required for the processor to run; outputs silence
    this.node = node;
  }

  stop() {
    this.stopping = true;
    try { this.node?.disconnect(); } catch { /* already gone */ }
    try { this.ctx?.close(); } catch { /* already closed */ }
    try { this.worker?.terminate(); } catch { /* already gone */ }
  }
}
