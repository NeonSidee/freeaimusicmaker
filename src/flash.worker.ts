// Runs ACE Music v1 Flash in the visitor's browser, speaking the same messages
// as the main engine worker so the page treats both the same way.
// The heavy lifting is done by the ace-open-music WebAssembly + WebGPU build
// (public/flash, Apache-2.0): a download worker that saves the model to this
// device, a worker for the music language model and one for the audio.
// Each part runs in its own worker that is closed before the next one starts,
// so only one part sits in graphics memory at a time.
import type { FromWorker, SongSettings, ToWorker, Tuning } from "./protocol";

/** Pinned copy of the in-browser model files on Hugging Face. */
const FLASH_BASE = "https://huggingface.co/pjhauser/ace-music-v1-flash-webgpu-gguf/resolve/main";
const FOLDER = "ace-music-v1-flash";

interface ModelFile {
  readonly key: string;
  readonly name: string;
  readonly size: number;
}
const PROFILES: Record<"desktop" | "mobile", readonly ModelFile[]> = {
  desktop: [
    { key: "lm", name: "lm-Q4_K_M.gguf", size: 1547020160 },
    { key: "dit", name: "dit-Q4_K.gguf", size: 2020739872 },
    { key: "decoder", name: "audio-decoder-f16.gguf", size: 362271648 },
  ],
  mobile: [
    { key: "lm", name: "lm-mobile-Q2_K.gguf", size: 1026615008 },
    { key: "dit", name: "dit-mobile-Q3_K.gguf", size: 1269435168 },
    { key: "decoder", name: "audio-decoder-f16.gguf", size: 362271648 },
  ],
};

const post = (message: FromWorker, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(message, transfer);

let current: Worker | undefined;
let cancelled = false;

interface Plan {
  /** Which file set: browsers cap single GPU buffers at 2 GiB, which the bigger set can trip. */
  files: "desktop" | "mobile";
  /** One pass of the looped language model instead of two, and a shorter context. */
  lmLight: boolean;
  /** Small audio windows: only needed where a long GPU job could reset the driver (phones, shared-memory chips). */
  ditLight: boolean;
  /** Both models loaded together, the audio starting while the music is written. Off on cards
   * with less memory: there each model is loaded alone, used, and let go before the next. */
  together: boolean;
}

/** Phones and graphics chips that share memory get the lighter files and smaller steps. */
async function plan(tune: Tuning["flash"], tier: Tuning["tier"] = "low"): Promise<Plan> {
  let p: Plan = { files: "mobile", lmLight: true, ditLight: true, together: false };
  if (!/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)) {
    try {
      const gpu = (navigator as Navigator & { gpu?: GPU }).gpu;
      const adapter = await gpu?.requestAdapter({ powerPreference: "high-performance" });
      const info: { vendor?: string } = (adapter as (GPUAdapter & { info?: { vendor?: string } }) | null | undefined)?.info ?? {};
      const discrete = info.vendor === "nvidia" || info.vendor === "amd";
      // Every file of the full set fits within the 2 GiB a browser allows for one GPU buffer
      if (adapter) {
        // The full files everywhere: the cut-down ones sound noticeably worse. Smaller graphics
        // chips load one model at a time and render the audio in short pieces, so no single
        // job runs long enough for the driver to reset it.
        p = {
          files: "desktop",
          lmLight: false,
          ditLight: !discrete,
          together: discrete && (tier === "max" || tier === "high"),
        };
      }
    } catch {
      /* keep the safe plan */
    }
  }
  return { ...p, ...(tune ?? {}) };
}

async function folder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(FOLDER, { create: true });
}

/** Run one helper worker until it says done; everything else it says goes to onMessage. */
function runWorker<T>(path: string, message: unknown, onMessage: (m: Record<string, unknown>) => void, transfer: Transferable[] = []): Promise<T> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL(path, self.location.origin), { type: "module" });
    current = w;
    w.onmessage = (event: MessageEvent<Record<string, unknown>>) => {
      const m = event.data;
      if (m.type === "done") {
        w.terminate();
        if (current === w) current = undefined;
        resolve(m as T);
      } else if (m.type === "error") {
        w.terminate();
        if (current === w) current = undefined;
        reject(new Error(cancelled || m.aborted ? "Cancelled" : String(m.error)));
      } else {
        onMessage(m);
      }
    };
    w.onerror = (event) => {
      w.terminate();
      if (current === w) current = undefined;
      reject(new Error(event.message || "Flash worker failed"));
    };
    w.postMessage(message, transfer);
  });
}

function wavBlob(pcm: Float32Array, sampleRate: number, channels: number): Blob {
  const frames = pcm.length / channels;
  const buffer = new ArrayBuffer(44 + frames * channels * 2);
  const view = new DataView(buffer);
  const text = (offset: number, s: string) => [...s].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + frames * channels * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, frames * channels * 2, true);
  // Keep the loudest moment just under full scale, so nothing clips
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]!));
  const gain = peak > 0.98 ? 0.98 / peak : 1;
  for (let i = 0; i < pcm.length; i++) {
    const v = Math.max(-1, Math.min(1, pcm[i]! * gain));
    view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

/** The words the model reads, from the page's own settings. */
function caption(settings: SongSettings): string {
  const parts = [settings.style.trim() || "Pop song"];
  if (settings.bpm) parts.push(`${settings.bpm} BPM`);
  if (settings.keyscale) parts.push(`in ${settings.keyscale}`);
  return parts.join(", ");
}

async function generate(jobId: string, settings: SongSettings, seed: number, tuning: Tuning) {
  cancelled = false;
  const p = await plan(tuning.flash, tuning.tier);
  const files = PROFILES[p.files];
  const total = files.reduce((a, f) => a + f.size, 0);
  const stage = (name: string, completed = 0, of = 1) => post({ type: "stage", jobId, stage: name, completed, total: of });
  stage("starting");

  // 1. Make sure the model is saved on this device (picks up where it stopped)
  // Count only what this visit fetches: whatever is already saved isn't a download
  let base = 0;
  try {
    for await (const handle of (await folder() as unknown as { values(): AsyncIterable<FileSystemFileHandle> }).values()) {
      if (handle.kind === "file") base += (await handle.getFile()).size;
    }
  } catch {
    /* empty */
  }
  let lastSent = 0;
  await runWorker("/flash/workers/download-worker.js", { type: "download", files, primaryBase: FLASH_BASE, fallbackBase: "", totalSize: total }, (m) => {
    if (m.type !== "progress") return;
    const done = Math.max(0, Number(m.totalDone ?? 0) - base);
    if (done - lastSent > 4e6) {
      lastSent = done;
      post({ type: "download", jobId, loadedBytes: done });
    }
  });
  stage("downloads.done");
  if (cancelled) throw new Error("Cancelled");

  // 2. The language model plans the song and writes its music tokens; the audio model starts
  // on each 30-second window as soon as its tokens are written. Both stay loaded for the next song.
  const text = settings.instrumental ? "" : settings.lyrics;
  const duration = Math.max(10, Math.min(180, settings.durationSeconds));
  stage("lm.load");
  const lmW = helper("lm");
  const auW = helper("audio");
  // With less graphics memory the audio model waits until the language model has let go
  const held: [unknown, Transferable[]][] = [];
  const toAudio = (message: unknown, transfer: Transferable[] = []) => {
    if (p.together) auW.postMessage(message, transfer);
    else held.push([message, transfer]);
  };
  const audio = await new Promise<{ pcm: Float32Array; sampleRate: number; channels: number }>((resolve, reject) => {
    let lmDone = false;
    let written = 0;
    let budget = Math.floor(duration * 25);
    const fail = (m: Record<string, unknown>) => {
      lmW.onmessage = null;
      auW.onmessage = null;
      lmW.postMessage({ type: "cancel" });
      auW.postMessage({ type: "cancel" });
      reject(new Error(cancelled ? "Cancelled" : String(m.error)));
    };
    lmW.onmessage = (event: MessageEvent<Record<string, unknown>>) => {
      const m = event.data;
      if (m.type === "status" && m.phase === "lm_plan") stage("lm.cot", 0, 1);
      else if (m.type === "token_progress" && !m.isMusic) stage("lm.cot", Math.min(1, Number(m.count) / 300), 1);
      else if (m.type === "cond") {
        budget = Number(m.total);
        stage("lm.codes", 0, budget);
        toAudio(
          {
            type: "begin",
            promptIds: m.promptIds,
            lyricIds: m.lyricIds,
            total: budget,
            seed,
            steps: settings.fast ? 8 : 12,
            ditFile: files[1]!.name,
            mobileMode: p.ditLight,
            keepLoaded: p.together,
            streaming: p.together,
          },
          [(m.promptIds as Int32Array).buffer, (m.lyricIds as Int32Array).buffer],
        );
      } else if (m.type === "tokens") {
        const ids = m.ids as Int32Array;
        written += ids.length;
        toAudio({ type: "tokens", ids }, [ids.buffer]);
        stage("lm.codes", written, budget);
      } else if (m.type === "done") {
        lmDone = true;
        toAudio({ type: "end" });
        if (!p.together) {
          // Closing the worker frees its graphics memory at once
          lmW.onmessage = null;
          releaseOne("lm");
          for (const [message, transfer] of held) auW.postMessage(message, transfer);
          held.length = 0;
        }
      } else if (m.type === "error") fail(m);
    };
    auW.onmessage = (event: MessageEvent<Record<string, unknown>>) => {
      const m = event.data;
      if (m.type === "dit_step" && lmDone) {
        const windows = Number(m.totalWindows) || 1;
        const steps = Number(m.totalSteps) || 1;
        stage("flash.dit", (Number(m.window) - 1) * steps + Number(m.step), windows * steps);
      } else if (m.type === "status" && (m.phase === "dec_load" || m.phase === "dec_run")) stage("vae", m.phase === "dec_run" ? 1 : 0, 2);
      else if (m.type === "dec_progress") stage("vae", Number(m.done), Number(m.total));
      else if (m.type === "done") {
        lmW.onmessage = null;
        auW.onmessage = null;
        resolve(m as unknown as { pcm: Float32Array; sampleRate: number; channels: number });
      } else if (m.type === "error") fail(m);
    };
    lmW.postMessage({
      type: "run",
      caption: caption(settings),
      lyrics: text,
      duration,
      seed,
      loopDepth: settings.fast ? 1 : 2,
      lmFile: files[0]!.name,
      mobileMode: p.lmLight,
    });
  });
  if (cancelled) throw new Error("Cancelled");
  // Without room for both, neither stays loaded between songs
  if (!p.together) release();
  const wav = wavBlob(audio.pcm, audio.sampleRate, audio.channels);
  post({ type: "done", jobId, seed, durationSeconds: audio.pcm.length / audio.channels / audio.sampleRate, wav });
}

/** The two model workers live between songs so the models stay loaded. */
const helpers: Partial<Record<"lm" | "audio", Worker>> = {};
function helper(kind: "lm" | "audio"): Worker {
  let w = helpers[kind];
  if (!w) {
    w = new Worker(new URL(kind === "lm" ? "/flash/workers/lm-stream.js" : "/flash/workers/audio-stream.js", self.location.origin), { type: "module" });
    w.onerror = (event) => {
      // A crashed helper takes its model with it; the next song starts a fresh one
      helpers[kind]?.terminate();
      delete helpers[kind];
      post({ type: "error", jobId: running ?? "", message: event.message || "Flash worker failed" });
    };
    helpers[kind] = w;
  }
  return w;
}
function releaseOne(kind: "lm" | "audio") {
  helpers[kind]?.terminate();
  delete helpers[kind];
}
function release() {
  releaseOne("lm");
  releaseOne("audio");
}

let running: string | undefined;
self.onmessage = async (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === "cancel") {
    cancelled = true;
    current?.postMessage({ type: "cancel" });
    helpers.lm?.postMessage({ type: "cancel" });
    helpers.audio?.postMessage({ type: "cancel" });
    return;
  }
  if (message.type === "release") {
    if (!running) release();
    return;
  }
  if (message.type === "warm") {
    // Load both models onto the graphics card ahead of the first song, if they're saved and fit
    if (running) return;
    const p = await plan(message.tuning.flash, message.tuning.tier);
    if (!p.together) return;
    const files = PROFILES[p.files];
    try {
      const dir = await folder();
      for (const f of files) {
        const file = await (await dir.getFileHandle(f.name)).getFile();
        if (file.size !== f.size) return;
      }
    } catch {
      return;
    }
    helper("lm").postMessage({ type: "warm", lmFile: files[0]!.name, loopDepth: 2 });
    helper("audio").postMessage({ type: "warm", ditFile: files[1]!.name });
    return;
  }
  if (message.type === "clearCache") {
    try {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry(FOLDER, { recursive: true });
    } catch {
      /* nothing saved */
    }
    post({ type: "cacheCleared" });
    return;
  }
  if (message.type !== "generate" || running) return;
  running = message.jobId;
  try {
    await generate(message.jobId, message.settings, message.seed >>> 0, message.tuning);
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    if (cancelled || text === "Cancelled") post({ type: "cancelled", jobId: message.jobId });
    else post({ type: "error", jobId: message.jobId, message: text });
  } finally {
    running = undefined;
    current?.terminate();
    current = undefined;
  }
};

export {};
