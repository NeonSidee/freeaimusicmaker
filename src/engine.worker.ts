/// <reference lib="webworker" />
// Runs ACE-Step on the visitor's GPU, off the main thread so the page stays responsive.
import {
  AceStepWebGpu,
  releaseResidentDitWeights,
  releaseResidentVae,
  requestAceDevice,
  type AceDeviceContext,
} from "@zeon.net/ace-step-webgpu";
import {
  CachedModelSource,
  huggingFaceSource,
  turboSchedule,
  type ModelFileInfo,
  type ModelSource,
} from "@zeon.net/ace-step-webgpu/core";
import { BrowserCacheStorage } from "./cache";
import { ReadAheadSource } from "./readahead";
import {
  BUNDLE_REPO,
  BUNDLE_REVISION,
  XL_TURBO_REPO,
  XL_TURBO_REVISION,
  type ModelId,
} from "./models";
import type { FromWorker, MemoryTier, SongSettings, ToWorker, Tuning } from "./protocol";

declare const self: DedicatedWorkerGlobalScope;

const post = (message: FromWorker) => self.postMessage(message);
const cacheStorage = new BrowserCacheStorage();

let context: AceDeviceContext | undefined;
let engine: AceStepWebGpu | undefined;
let engineModel: ModelId | undefined;
interface Job {
  id: string;
  controller: AbortController;
  /** The graphics device was lost mid-song (usually: out of graphics memory). */
  lost: boolean;
}
let currentJob: Job | undefined;

// ---- speed tuning: what the engine keeps on the graphics card ----
interface EngineSwitches {
  __aceReference?: boolean;
  __aceResident?: { budgetBytes: number } | undefined;
  __aceVaeChunkFrames?: number | undefined;
  __aceFastOff?: string | undefined;
}
const switches = globalThis as EngineSwitches;
let appliedTuning = "";

/**
 * high: plenty of graphics memory, keep the whole model loaded.
 * mid:  keep the main model loaded (about 3.5 GB).
 * low:  keep only part of it; the rest is reloaded each step.
 */
function applyTuning(tuning: Tuning) {
  const key = `${tuning.tier}:${tuning.reference === true}:${tuning.fastOff ?? ""}`;
  if (key === appliedTuning) return;
  if (appliedTuning !== "") releaseKept();
  appliedTuning = key;
  if (tuning.reference) {
    switches.__aceReference = true;
    switches.__aceResident = undefined;
    switches.__aceVaeChunkFrames = undefined;
    return;
  }
  switches.__aceReference = false;
  switches.__aceFastOff = tuning.fastOff;
  switches.__aceResident = {
    budgetBytes: tuning.tier === "high" ? Number.POSITIVE_INFINITY : tuning.tier === "mid" ? 4.5e9 : 1.3e9,
  };
  switches.__aceVaeChunkFrames = tuning.tier === "high" ? 128 : tuning.tier === "mid" ? 64 : 32;
}

/** Give back the graphics memory held between songs (the device stays). */
function releaseKept() {
  if (!context) return;
  try {
    releaseResidentDitWeights(context.device);
    releaseResidentVae(context.device);
  } catch (error) {
    console.warn("Could not release kept weights", error);
  }
}

/** Drop the device entirely; the next song starts from a clean one. */
function resetGpu() {
  try {
    engine?.dispose();
  } catch {
    /* a lost device cannot be disposed */
  }
  try {
    context?.destroy();
  } catch {
    /* already gone */
  }
  engine = undefined;
  engineModel = undefined;
  context = undefined;
}

/** Counts bytes that actually come over the network (cache hits never reach it). */
class CountingSource implements ModelSource {
  readonly id: string;
  constructor(
    private readonly inner: ModelSource,
    private readonly onBytes: (bytes: number) => void,
  ) {
    this.id = inner.id;
  }
  readText(path: string, signal?: AbortSignal) {
    return this.inner.readText(path, signal);
  }
  readJson(path: string, signal?: AbortSignal) {
    return this.inner.readJson(path, signal);
  }
  async readRange(path: string, start: number, end: number, signal?: AbortSignal) {
    const data = await this.inner.readRange(path, start, end, signal);
    this.onBytes(data.byteLength);
    return data;
  }
  stat(path: string, signal?: AbortSignal): Promise<ModelFileInfo> {
    return this.inner.stat(path, signal);
  }
}

let networkBytes = 0;
let reportBytes: (() => void) | undefined;

// ---- timing profile: where each song's time goes (printed to the console) ----
interface ProfileSum { ms: number; n: number; mb: number }
let profileSums: Record<string, ProfileSum> = {};
let profileEvents: [number, string, number, number][] = [];
let profileStart = 0;
const prof = (key: string, ms: number, bytes = 0) => {
  const sum = (profileSums[key] ??= { ms: 0, n: 0, mb: 0 });
  sum.ms += ms;
  sum.n += 1;
  sum.mb += bytes / 1e6;
};
(globalThis as { __prof?: typeof prof }).__prof = prof;

/** Times every read the engine makes (cache hits and downloads alike). */
class TimedSource implements ModelSource {
  readonly id: string;
  constructor(private readonly inner: ModelSource, private readonly key: string) {
    this.id = inner.id;
  }
  readText(path: string, signal?: AbortSignal) {
    return this.inner.readText(path, signal);
  }
  readJson(path: string, signal?: AbortSignal) {
    return this.inner.readJson(path, signal);
  }
  async readRange(path: string, start: number, end: number, signal?: AbortSignal) {
    const t0 = performance.now();
    const data = await this.inner.readRange(path, start, end, signal);
    prof(this.key, performance.now() - t0, data.byteLength);
    return data;
  }
  stat(path: string, signal?: AbortSignal): Promise<ModelFileInfo> {
    return this.inner.stat(path, signal);
  }
}

function source(ref: Parameters<typeof huggingFaceSource>[0]): ModelSource {
  const counted = new CountingSource(huggingFaceSource(ref), (bytes) => {
    networkBytes += bytes;
    reportBytes?.();
  });
  const timedNet = new TimedSource(counted, "net");
  return new TimedSource(new CachedModelSource(new ReadAheadSource(timedNet), { cache: cacheStorage }), "read");
}

function sourcesFor(model: ModelId) {
  const bundle = { repo: BUNDLE_REPO, revision: BUNDLE_REVISION };
  return {
    qwen: source({ ...bundle, subdirectory: "Qwen3-Embedding-0.6B" }),
    vae: source({ ...bundle, subdirectory: "vae" }),
    ace:
      model === "hq"
        ? source({ repo: XL_TURBO_REPO, revision: XL_TURBO_REVISION })
        : source({ ...bundle, subdirectory: "acestep-v15-turbo" }),
  };
}

async function getEngine(model: ModelId): Promise<AceStepWebGpu> {
  if (!context) {
    context = await requestAceDevice({
      powerPreference: "high-performance",
      label: "song-generator",
      requiredLimits: (limits) => ({
        maxBufferSize: limits.maxBufferSize,
        maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize,
      }),
      onUncapturedError: (error) => console.error("GPU error:", error.message),
    });
    const lostContext = context;
    void lostContext.lost.then((info) => {
      if (context !== lostContext) return;
      engine = undefined;
      engineModel = undefined;
      context = undefined;
      if (currentJob) {
        // Stop the song where it is; generate() decides whether to retry lighter.
        currentJob.lost = true;
        currentJob.controller.abort();
      } else {
        post({ type: "deviceLost", message: info.message || "The graphics card was reset." });
      }
    });
  }
  if (engine && engineModel === model) return engine;
  if (engine) releaseKept(); // another model's weights are no use to this one
  engine?.dispose();
  engine = await AceStepWebGpu.create({ device: context.device, sources: sourcesFor(model) });
  engineModel = model;
  return engine;
}

function lyricsFor(settings: SongSettings): string {
  const text = settings.lyrics.trim();
  return settings.instrumental || text === "" ? "[Instrumental]" : text;
}

function isMemoryError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /out of memory|OOM|allocation|DEVICE_LIMIT_EXCEEDED|device (is |was )?lost/i.test(text);
}

async function generate(jobId: string, settings: SongSettings, seed: number, tuning: Tuning) {
  const job: Job = { id: jobId, controller: new AbortController(), lost: false };
  currentJob = job;
  networkBytes = 0;
  let lastReport = 0;
  reportBytes = () => {
    const now = performance.now();
    if (now - lastReport < 200) return;
    lastReport = now;
    post({ type: "download", jobId, loadedBytes: networkBytes });
  };

  let tier: MemoryTier = tuning.tier;
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        applyTuning({ ...tuning, tier });
        await generateOnce(job, settings, seed, tier);
        return;
      } catch (error) {
        if (job.controller.signal.aborted && !job.lost) {
          post({ type: "cancelled", jobId });
          return;
        }
        const memory = job.lost || isMemoryError(error);
        if (memory && attempt === 0 && !tuning.reference && tier !== "low") {
          // Not enough graphics memory to keep the model loaded: start over, lighter.
          console.warn("Retrying with less graphics memory", error);
          tier = "low";
          post({ type: "tier", tier });
          resetGpu();
          job.lost = false;
          job.controller = new AbortController();
          continue;
        }
        console.error(error);
        post({
          type: "error",
          jobId,
          message: friendlyError(job.lost ? new Error("out of memory: the graphics device was lost") : error, settings),
        });
        return;
      }
    }
  } finally {
    reportBytes = undefined;
    if (currentJob?.id === jobId) currentJob = undefined;
  }
}

async function generateOnce(job: Job, settings: SongSettings, seed: number, tier: MemoryTier) {
  const jobId = job.id;
  post({ type: "stage", jobId, stage: "starting", completed: 0, total: 1 });
  profileSums = {};
  profileEvents = [];
  profileStart = performance.now();
  const ace = await getEngine(settings.model);
  prof("engine", performance.now() - profileStart);
  const instrumental = lyricsFor(settings) === "[Instrumental]";
  const result = await ace.generate({
    prompt: settings.style.trim() || "Catchy modern pop song",
    lyrics: lyricsFor(settings),
    durationSeconds: settings.durationSeconds,
    seed,
    language: instrumental ? undefined : settings.language,
    bpm: settings.bpm,
    keyscale: settings.keyscale,
    schedule: settings.fast ? turboSchedule({ inferSteps: 4 }) : undefined,
    signal: job.controller.signal,
    onProgress: (stage, completed, total) => {
      profileEvents.push([Math.round(performance.now() - profileStart), stage, completed, total]);
      post({ type: "stage", jobId, stage, completed, total });
    },
  });
  const generatedMs = performance.now() - profileStart;
  post({ type: "download", jobId, loadedBytes: networkBytes });
  post({ type: "stage", jobId, stage: "encoding mp3", completed: 0, total: 1 });
  const wav = result.toBlob(16);
  const mp3Start = performance.now();
  const mp3 = await encodeMp3(result.pcm, result.samplesPerChannel, result.sampleRate);
  prof("mp3", performance.now() - mp3Start);
  // A quick fingerprint of the audio, to compare runs when tuning
  let peak = 0;
  let energy = 0;
  for (let i = 0; i < result.pcm.length; i += 97) {
    const v = Math.abs(result.pcm[i]!);
    if (v > peak) peak = v;
    energy += v * v;
  }
  post({
    type: "profile",
    jobId,
    profile: {
      seconds: settings.durationSeconds,
      fast: settings.fast,
      tier,
      mode: appliedTuning,
      totalMs: Math.round(performance.now() - profileStart),
      generateMs: Math.round(generatedMs),
      sums: Object.fromEntries(
        Object.entries(profileSums).map(([k, v]) => [k, { ms: Math.round(v.ms), n: v.n, mb: Math.round(v.mb) }]),
      ),
      events: profileEvents,
      audio: { peak: +peak.toFixed(4), rms: +Math.sqrt(energy / (result.pcm.length / 97)).toFixed(5) },
    },
  });
  post({ type: "done", jobId, seed: result.seed, durationSeconds: result.durationSeconds, wav, mp3 });
}

function friendlyError(error: unknown, settings: SongSettings): string {
  const text = error instanceof Error ? error.message : String(error);
  if (/out of memory|allocation|OOM|exceeds/i.test(text)) {
    return settings.model === "hq"
      ? "Your computer ran out of room for this song. Switch Quality to Standard or pick a shorter length."
      : "Your computer ran out of room for this song. Pick a shorter length, close other tabs and games, then try again.";
  }
  if (/fetch|network|Failed to load|ModelSource|status 5\d\d/i.test(text)) {
    return "The setup download was interrupted. Check your connection and press Make my song again. Finished parts are kept.";
  }
  if (/WebGPU|adapter|requestDevice/i.test(text)) {
    return "This browser couldn't get ready to make songs. Use Chrome or Edge on a computer with hardware acceleration turned on.";
  }
  return `Something went wrong while making the song: ${text}`;
}

async function encodeMp3(pcm: Float32Array, samples: number, sampleRate: number): Promise<Blob> {
  const { Mp3Encoder } = await import("@breezystack/lamejs");
  const encoder = new Mp3Encoder(2, sampleRate, 192);
  const block = 1152 * 20;
  const left = new Int16Array(block);
  const right = new Int16Array(block);
  const parts: BlobPart[] = [];
  const toInt16 = (v: number) => Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
  for (let offset = 0; offset < samples; offset += block) {
    const n = Math.min(block, samples - offset);
    for (let i = 0; i < n; i++) {
      left[i] = toInt16(pcm[offset + i]!);
      right[i] = toInt16(pcm[samples + offset + i]!);
    }
    const chunk = encoder.encodeBuffer(left.subarray(0, n), right.subarray(0, n));
    if (chunk.length) parts.push(chunk.slice());
  }
  const tail = encoder.flush();
  if (tail.length) parts.push(tail.slice());
  return new Blob(parts, { type: "audio/mpeg" });
}

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  switch (message.type) {
    case "generate":
      void generate(message.jobId, message.settings, message.seed, message.tuning);
      break;
    case "cancel":
      currentJob?.controller.abort();
      break;
    case "clearCache":
      void cacheStorage.clear().then(() => post({ type: "cacheCleared" }));
      break;
    case "release":
      // Only ever between songs: frees all graphics memory this tab holds.
      if (!currentJob) resetGpu();
      break;
  }
};
