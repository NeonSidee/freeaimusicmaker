/// <reference lib="webworker" />
// Runs ACE-Step on the visitor's GPU, off the main thread so the page stays responsive.
import {
  AceStepWebGpu,
  prewarmTextToMusic,
  releaseResidentCondition,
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
  __aceResident?: { budgetBytes: number; condition: boolean; hostBytes: number } | undefined;
  __aceVaeChunkFrames?: number | undefined;
  __aceFastOff?: string | undefined;
}
const switches = globalThis as EngineSwitches;
let appliedTuning = "";

/**
 * What stays on the graphics card between steps and songs:
 *   max   everything, for either model (16 GB cards and up)
 *   high  everything for the standard model, about 5 GB (8 GB cards and up)
 *   mid   the main model only, about 3.5 GB; text encoders reload per song
 *   low   part of the main model; the rest reloads each step
 */
function applyTuning(tuning: Tuning, model: ModelId) {
  const key = `${tuning.tier}:${tuning.reference === true}:${tuning.fastOff ?? ""}:${model}:${tuning.hostBytes ?? 0}`;
  if (key === appliedTuning) return;
  if (appliedTuning !== "") releaseKept();
  appliedTuning = key;
  if (tuning.reference) {
    switches.__aceReference = true;
    switches.__aceResident = undefined;
    switches.__aceVaeChunkFrames = undefined;
    return;
  }
  const large = model === "hq";
  const budgets: Record<MemoryTier, number> = {
    max: Number.POSITIVE_INFINITY,
    high: large ? 6.5e9 : Number.POSITIVE_INFINITY,
    mid: 4.5e9,
    low: 1.3e9,
  };
  switches.__aceReference = false;
  switches.__aceFastOff = tuning.fastOff;
  switches.__aceResident = {
    budgetBytes: budgets[tuning.tier],
    condition: tuning.tier === "max" || (tuning.tier === "high" && !large),
    hostBytes: tuning.hostBytes ?? 0,
  };
  // Longer windows waste less on overlap but need more scratch memory
  switches.__aceVaeChunkFrames = tuning.tier === "max" ? 128 : tuning.tier === "low" ? 32 : 64;
}

/** Give back the graphics memory held between songs (the device stays). */
function releaseKept() {
  if (!context) return;
  try {
    releaseResidentDitWeights(context.device);
    releaseResidentVae(context.device);
    releaseResidentCondition(context.device);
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

// ---- warm-up: load the model onto the graphics card before it is asked for ----
let warming: { controller: AbortController; done: Promise<void> } | undefined;

/** Stop a warm-up in progress and wait for it to let go of the device. */
async function stopWarming() {
  const current = warming;
  if (!current) return;
  current.controller.abort();
  await current.done;
}

function warm(model: ModelId, tuning: Tuning) {
  if (currentJob || warming || tuning.reference) return;
  const controller = new AbortController();
  const done = (async () => {
    try {
      applyTuning(tuning, model);
      await getEngine(model);
      if (!context) return;
      await prewarmTextToMusic(context.device, sourcesFor(model), { signal: controller.signal });
    } catch (error) {
      // A warm-up is only a head start; the song itself reports real problems.
      if (!controller.signal.aborted) console.warn("Warm-up stopped", error);
    }
  })().finally(() => {
    if (warming?.controller === controller) warming = undefined;
  });
  warming = { controller, done };
}

function isMemoryError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /out of memory|OOM|allocation|DEVICE_LIMIT_EXCEEDED|device (is |was )?lost/i.test(text);
}

/** The fast engine path failed its own check; the original path should be used instead. */
class FastPathError extends Error {}

async function generate(jobId: string, settings: SongSettings, seed: number, tuning: Tuning) {
  const job: Job = { id: jobId, controller: new AbortController(), lost: false };
  currentJob = job;
  await stopWarming();
  networkBytes = 0;
  let lastReport = 0;
  reportBytes = () => {
    const now = performance.now();
    if (now - lastReport < 200) return;
    lastReport = now;
    post({ type: "download", jobId, loadedBytes: networkBytes });
  };

  let tier: MemoryTier = tuning.tier;
  let reference = tuning.reference === true;
  let attempts = 0;
  const restart = () => {
    resetGpu();
    job.lost = false;
    job.controller = new AbortController();
  };
  try {
    for (;;) {
      try {
        applyTuning({ ...tuning, tier, reference }, settings.model);
        if (tuning.simulate && attempts === 0) {
          attempts += 1;
          await getEngine(settings.model);
          throw tuning.simulate === "memory" ? new Error("out of memory (simulated)") : new FastPathError("simulated");
        }
        attempts += 1;
        await generateOnce(job, settings, seed, reference);
        return;
      } catch (error) {
        if (job.controller.signal.aborted && !job.lost) {
          post({ type: "cancelled", jobId });
          return;
        }
        if (!reference && error instanceof FastPathError) {
          // Something about this graphics driver disagrees with the fast path.
          console.warn("Fast path check failed; using the original engine", error);
          reference = true;
          post({ type: "engine", reference: true, reason: error.message.slice(0, 300) });
          restart();
          continue;
        }
        if (!reference && tier !== "low" && (job.lost || isMemoryError(error))) {
          // Not enough graphics memory to keep the model loaded: start over, lighter.
          console.warn("Retrying with less graphics memory", error);
          tier = "low";
          post({ type: "tier", tier });
          restart();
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

async function generateOnce(job: Job, settings: SongSettings, seed: number, reference: boolean) {
  const jobId = job.id;
  post({ type: "stage", jobId, stage: "starting", completed: 0, total: 1 });
  profileSums = {};
  profileEvents = [];
  profileStart = performance.now();
  const ace = await getEngine(settings.model);
  prof("engine", performance.now() - profileStart);
  const device = context!.device;
  const instrumental = lyricsFor(settings) === "[Instrumental]";
  // A shader a driver rejects does not throw: it silently computes nothing.
  // Catch that here so a bad result is never handed over as a song.
  device.pushErrorScope("validation");
  let problem: GPUError | null = null;
  let result: Awaited<ReturnType<AceStepWebGpu["generate"]>>;
  try {
    result = await ace.generate({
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
  } finally {
    problem = await device.popErrorScope().catch(() => null);
  }
  if (problem) {
    console.error("GPU validation:", problem.message);
    if (!reference) throw new FastPathError(problem.message);
  }
  const generatedMs = performance.now() - profileStart;
  // A quick fingerprint of the audio: catches silence and NaN, and compares runs when tuning
  let peak = 0;
  let energy = 0;
  for (let i = 0; i < result.pcm.length; i += 97) {
    const v = Math.abs(result.pcm[i]!);
    if (v > peak) peak = v;
    energy += v * v;
  }
  const rms = Math.sqrt(energy / Math.max(1, result.pcm.length / 97));
  if (!reference && !(Number.isFinite(rms) && rms > 1e-6 && peak < 50)) {
    throw new FastPathError(`Unusable audio (rms ${rms}, peak ${peak})`);
  }
  post({ type: "download", jobId, loadedBytes: networkBytes });
  const wav = result.toBlob(16);
  post({
    type: "profile",
    jobId,
    profile: {
      seconds: settings.durationSeconds,
      fast: settings.fast,
      mode: appliedTuning,
      totalMs: Math.round(performance.now() - profileStart),
      generateMs: Math.round(generatedMs),
      sums: Object.fromEntries(
        Object.entries(profileSums).map(([k, v]) => [k, { ms: Math.round(v.ms), n: v.n, mb: Math.round(v.mb) }]),
      ),
      events: profileEvents,
      audio: { peak: +peak.toFixed(4), rms: +rms.toFixed(5) },
    },
  });
  post({ type: "done", jobId, seed: result.seed, durationSeconds: result.durationSeconds, wav });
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

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  switch (message.type) {
    case "generate":
      void generate(message.jobId, message.settings, message.seed, message.tuning);
      break;
    case "warm":
      warm(message.model, message.tuning);
      break;
    case "cancel":
      currentJob?.controller.abort();
      break;
    case "clearCache":
      // Let go of the loaded model too, so the space and graphics memory both come back
      void stopWarming()
        .then(() => {
          if (!currentJob) resetGpu();
          return cacheStorage.clear();
        })
        .catch((error: unknown) => console.warn("Delete failed", error))
        .then(() => post({ type: "cacheCleared" }));
      break;
    case "release":
      // Only ever between songs: frees all graphics memory this tab holds.
      if (!currentJob) void stopWarming().then(() => { if (!currentJob) resetGpu(); });
      break;
  }
};
