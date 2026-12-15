import "@fontsource-variable/bricolage-grotesque/opsz.css";
import "@fontsource-variable/instrument-sans";
import { inspectWebGpuSupport } from "@zeon.net/ace-step-webgpu";
import { deleteSong, listSongs, saveSong, titleFor, type SavedSong } from "./history";
import { CACHE_NAME } from "./cache";
import { nextExample } from "./examples";
import { MODELS, formatGb, type ModelId } from "./models";
import type { FromWorker, SongSettings, ToWorker, Tuning } from "./protocol";
import { memoryTier, rememberTier } from "./tier";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const form = $<HTMLFormElement>("studio");
const lyricsEl = $<HTMLTextAreaElement>("lyrics");
const styleEl = $<HTMLTextAreaElement>("style");
const instrumentalEl = $<HTMLInputElement>("instrumental");
const languageEl = $<HTMLSelectElement>("language");
const versionsEl = $<HTMLSelectElement>("versions");
const bpmEl = $<HTMLInputElement>("bpm");
const keyEl = $<HTMLSelectElement>("key");
const speedEl = $<HTMLSelectElement>("speed");
const seedEl = $<HTMLInputElement>("seed");
const makeBtn = $<HTMLButtonElement>("make");
const firstRunEl = $<HTMLParagraphElement>("first-run");
const progressEl = $<HTMLDivElement>("progress");
const meterEl = $<HTMLElement>("meter");
const stageEl = $<HTMLSpanElement>("progress-stage");
const timeEl = $<HTMLSpanElement>("progress-time");
const downloadEl = $<HTMLParagraphElement>("progress-download");
const errorEl = $<HTMLParagraphElement>("error");

const songList = $<HTMLOListElement>("song-list");
const songsEmpty = $<HTMLParagraphElement>("songs-empty");
const songsSection = $<HTMLElement>("songs-section");
const cacheSizeEl = $<HTMLSpanElement>("cache-size");
const storageLineEl = $<HTMLParagraphElement>("storage-line");

const LANGUAGES: [string, string][] = [
  ["en", "English"], ["es", "Spanish"], ["pt", "Portuguese"], ["fr", "French"], ["de", "German"],
  ["it", "Italian"], ["nl", "Dutch"], ["pl", "Polish"], ["lt", "Lithuanian"], ["ru", "Russian"],
  ["uk", "Ukrainian"], ["tr", "Turkish"], ["ar", "Arabic"], ["hi", "Hindi"], ["id", "Indonesian"],
  ["vi", "Vietnamese"], ["th", "Thai"], ["ja", "Japanese"], ["ko", "Korean"], ["zh", "Chinese (Mandarin)"],
  ["yue", "Cantonese"], ["sv", "Swedish"], ["no", "Norwegian"], ["da", "Danish"], ["fi", "Finnish"],
  ["el", "Greek"], ["ro", "Romanian"], ["cs", "Czech"], ["hu", "Hungarian"], ["tl", "Tagalog"],
];
const NOTES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];



// ---------- form setup ----------

for (const [code, name] of LANGUAGES) languageEl.add(new Option(name, code));
for (const note of NOTES) {
  keyEl.add(new Option(`${note} major`, `${note} major`));
  keyEl.add(new Option(`${note} minor`, `${note} minor`));
}

const modelOptions = $<HTMLDivElement>("model-options");
for (const model of Object.values(MODELS)) {
  const label = document.createElement("label");
  label.className = "model-option";
  const input = document.createElement("input");
  input.type = "radio";
  input.name = "model";
  input.value = model.id;
  input.checked = model.id === "standard";
  const name = document.createElement("strong");
  name.textContent = model.name;
  const detail = document.createElement("span");
  detail.textContent = model.detail;
  label.append(input, name, detail);
  modelOptions.append(label);
}

function selectedModel(): ModelId {
  return (form.querySelector<HTMLInputElement>('input[name="model"]:checked')?.value as ModelId) ?? "standard";
}

const readyKey = (model: ModelId) => `songgen:ready:${model}`;
// Marker text that appears in the stored setup files for each quality level.
const CACHE_MARKER: Record<ModelId, string> = { standard: "acestep-v15-turbo", hq: "acestep-v15-xl-turbo" };
const setupDone: Record<ModelId, boolean> = { standard: false, hq: false };

// Setup counts as done only if a song finished before AND the files are still
// in this browser (people clear site data, browsers evict storage).
async function checkSetup() {
  let keys: string[] = [];
  try {
    if (await caches.has(CACHE_NAME)) {
      keys = (await (await caches.open(CACHE_NAME)).keys()).map((r) => decodeURIComponent(r.url));
    }
  } catch {
    keys = [];
  }
  for (const id of Object.keys(MODELS) as ModelId[]) {
    const stored = keys.some((k) => k.includes(CACHE_MARKER[id] + "/") || k.includes(CACHE_MARKER[id] + "@"))
      || keys.some((k) => k.includes(CACHE_MARKER[id]));
    const finished = localStorage.getItem(readyKey(id)) === "1";
    setupDone[id] = finished && stored;
    if (finished && !stored) localStorage.removeItem(readyKey(id));
  }
  updateFirstRunNote();
}

function updateFirstRunNote() {
  const model = MODELS[selectedModel()];
  firstRunEl.hidden = setupDone[model.id] || Boolean(activeJob);
  firstRunEl.textContent = `Your first song takes a few extra minutes for a one-time setup (about ${formatGb(model.approxBytes)} download). After that, songs start straight away.`;
}
modelOptions.addEventListener("change", updateFirstRunNote);
updateFirstRunNote();

// Section tags go on their own line at the cursor.
for (const button of document.querySelectorAll<HTMLButtonElement>(".tag")) {
  button.addEventListener("click", () => {
    const tag = button.dataset.tag ?? "";
    const { selectionStart: start, selectionEnd: end, value } = lyricsEl;
    const before = value.slice(0, start);
    const prefix = before === "" || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
    const insert = `${prefix}${tag}\n`;
    lyricsEl.setRangeText(insert, start, end, "end");
    autoInstrumental();
    lyricsEl.focus();
  });
}

// Instrumental follows the lyrics box: on while it's empty, off once someone
// writes, back on if they clear it. People can still switch it on by hand to
// keep their words but make a version without vocals.
const instrumentalHint = $<HTMLSpanElement>("instrumental-hint");
const sheetEl = lyricsEl.closest<HTMLElement>(".sheet")!;
const lyricsEmpty = () => lyricsEl.value.trim() === "";

function syncInstrumental() {
  const on = instrumentalEl.checked;
  languageEl.disabled = on;
  sheetEl.classList.toggle("is-instrumental", on && !lyricsEmpty());
  instrumentalHint.textContent = lyricsEmpty()
    ? "No lyrics yet, so the song has no vocals"
    : on
      ? "Your lyrics are kept but won't be sung"
      : "Your lyrics will be sung";
}
function autoInstrumental() {
  instrumentalEl.checked = lyricsEmpty();
  syncInstrumental();
}
lyricsEl.addEventListener("input", autoInstrumental);
instrumentalEl.addEventListener("change", () => {
  if (!instrumentalEl.checked && lyricsEmpty()) {
    // Vocals need words: send them to the lyrics box instead.
    instrumentalEl.checked = true;
    lyricsEl.focus();
  }
  syncInstrumental();
});
autoInstrumental();

// Genre chips add or remove themselves from the sound description.
const chips = [...document.querySelectorAll<HTMLButtonElement>("#style-chips .chip")];
function syncChips() {
  const parts = styleEl.value.split(",").map((p) => p.trim().toLowerCase());
  for (const chip of chips) chip.setAttribute("aria-pressed", String(parts.includes(chip.textContent!.toLowerCase())));
}
for (const chip of chips) {
  chip.addEventListener("click", () => {
    const word = chip.textContent!;
    const parts = styleEl.value.split(",").map((p) => p.trim()).filter(Boolean);
    const index = parts.findIndex((p) => p.toLowerCase() === word.toLowerCase());
    if (index >= 0) parts.splice(index, 1);
    else parts.push(word);
    styleEl.value = parts.join(", ");
    syncChips();
  });
}
styleEl.addEventListener("input", syncChips);

$<HTMLButtonElement>("surprise").addEventListener("click", () => {
  const example = nextExample();
  styleEl.value = example.style;
  lyricsEl.value = example.lyrics;
  autoInstrumental();
  syncChips();
});

// ---------- graphics card check ----------

let gpuSupported = false;
async function checkGpu() {
  if (!(navigator as Navigator & { gpu?: GPU }).gpu) {
    setPill("unsupported", "This browser can't run the AI");
    showError(
      /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)
        ? "Phones and tablets can't run the music model yet. Open this page on a computer in Chrome or Edge."
        : "This browser can't make songs yet. Open this page in Chrome or Edge on a computer.",
    );
    return;
  }
  try {
    const report = await inspectWebGpuSupport({ powerPreference: "high-performance" });
    if (!report.supported) {
      setPill("unsupported", "This computer isn't supported");
      showError("This computer can't make songs here. Try Chrome or Edge on a computer with a more recent graphics card.");
      console.info(report.reasons.join(" "));
      return;
    }
    gpuSupported = true;
    setPill("ready", "Ready to make music");
  } catch {
    setPill("unsupported", "Not ready");
    showError("Your browser couldn't get ready to make songs. Check that hardware acceleration is on in your browser settings, then reload.");
  }
}
// The page only speaks up when something is wrong; the card's message says what to do.
function setPill(_state: string, _text: string) {}

async function updateStorage() {
  try {
    const { usage } = await navigator.storage.estimate();
    // Only worth mentioning once the AI itself is stored (songs alone are tiny)
    const saved = (usage ?? 0) > 200 * 1024 * 1024;
    cacheSizeEl.textContent = saved ? formatGb(usage!) : "";
    storageLineEl.hidden = !saved;
  } catch {
    storageLineEl.hidden = true;
  }
}

// ---------- worker ----------

let worker: Worker | undefined;
function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./engine.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<FromWorker>) => onWorkerMessage(event.data);
    worker.onerror = (event) => {
      console.error(event);
      failJob("Something stopped unexpectedly. Reload the page and try again.");
    };
  }
  return worker;
}
const send = (message: ToWorker) => getWorker().postMessage(message);

$<HTMLButtonElement>("clear-cache").addEventListener("click", () => {
  if (activeJob) return;
  for (const model of Object.keys(MODELS)) localStorage.removeItem(readyKey(model as ModelId));
  send({ type: "clearCache" });
});

// ---------- generating ----------

interface Job {
  id: string;
  settings: SongSettings;
  seed: number;
  started: number;
  versionLabel: string;
}
let activeJob: Job | undefined;
let queue: Omit<Job, "started">[] = [];
let timer: number | undefined;
let downloadedBytes = 0;
let savedBefore = 0;
let setupFinished = false;
let samplingSteps = 8;

function readSettings(): SongSettings {
  const bpm = Number.parseInt(bpmEl.value, 10);
  const seed = Number.parseInt(seedEl.value, 10);
  return {
    style: styleEl.value,
    lyrics: lyricsEl.value,
    instrumental: instrumentalEl.checked,
    durationSeconds: Number((form.querySelector<HTMLInputElement>('input[name="length"]:checked')?.value) ?? 60),
    language: languageEl.value,
    bpm: Number.isFinite(bpm) ? Math.min(220, Math.max(40, bpm)) : undefined,
    keyscale: keyEl.value || undefined,
    seed: Number.isFinite(seed) && seed >= 0 ? seed : undefined,
    fast: speedEl.value === "fast",
    model: selectedModel(),
  };
}

function writeSettings(s: SongSettings) {
  styleEl.value = s.style;
  lyricsEl.value = s.lyrics;
  instrumentalEl.checked = s.instrumental;
  const length = form.querySelector<HTMLInputElement>(`input[name="length"][value="${s.durationSeconds}"]`);
  if (length) length.checked = true;
  languageEl.value = s.language;
  bpmEl.value = s.bpm ? String(s.bpm) : "";
  keyEl.value = s.keyscale ?? "";
  speedEl.value = s.fast ? "fast" : "best";
  seedEl.value = "";
  const model = form.querySelector<HTMLInputElement>(`input[name="model"][value="${s.model}"]`);
  if (model) model.checked = true;
  syncInstrumental();
  syncChips();
  updateFirstRunNote();
}

const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0]! % 2_147_483_647;

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const settings = readSettings();
  const versions = Number(versionsEl.value);
  const jobs = Array.from({ length: versions }, (_, i) => ({
    id: crypto.randomUUID(),
    settings,
    seed: i === 0 && settings.seed !== undefined ? settings.seed : randomSeed(),
    versionLabel: versions > 1 ? `Version ${i + 1} of ${versions}` : "",
  }));
  startJobs(jobs);
});

function startJobs(jobs: Omit<Job, "started">[]) {
  if (!gpuSupported) {
    showError("This browser or computer can't make songs. See the note at the top of the page.");
    return;
  }
  if (activeJob) return;
  hideError();
  void navigator.storage?.persist?.();
  queue = jobs;
  runNext();
}

function runNext() {
  const next = queue.shift();
  if (!next) {
    finishAll();
    return;
  }
  activeJob = { ...next, started: performance.now() };
  downloadedBytes = 0;
  savedBefore = 0;
  setupFinished = false;
  speedSamples = [];
  rateEl.textContent = "";
  samplingSteps = next.settings.fast ? 4 : 8;
  // Count what an earlier, interrupted setup already saved, so the bar resumes
  void navigator.storage?.estimate?.().then(({ usage }) => {
    savedBefore = (usage ?? 0) > 50e6 ? usage! : 0;
    renderDownload();
  });
  renderDownload();
  setBusy(true);
  firstRunEl.hidden = true;
  resetMeter();
  renderProgress("starting", 0, 1);
  window.clearTimeout(releaseTimer);
  send({ type: "generate", jobId: next.id, settings: next.settings, seed: next.seed, tuning: tuning() });
}

function onWorkerMessage(message: FromWorker) {
  if (message.type === "cacheCleared") {
    void checkSetup();
    void updateStorage();
    return;
  }
  if (message.type === "deviceLost") return; // only sent while idle; the next song starts clean
  if (message.type === "tier") {
    rememberTier(message.tier);
    return;
  }
  if (!activeJob || message.jobId !== activeJob.id) return;
  switch (message.type) {
    case "stage":
      renderProgress(message.stage, message.completed, message.total);
      break;
    case "profile":
      (window as unknown as { __profile?: unknown }).__profile = message.profile;
      console.debug("[timing]", JSON.stringify(message.profile));
      break;
    case "download":
      downloadedBytes = message.loadedBytes;
      renderDownload();
      renderSpeed();
      break;
    case "done": {
      const job = activeJob;
      localStorage.setItem(readyKey(job.settings.model), "1");
      setupDone[job.settings.model] = true;
      const song: SavedSong = {
        id: job.id,
        createdAt: Date.now(),
        title: titleFor(job.settings),
        settings: job.settings,
        seed: message.seed,
        durationSeconds: message.durationSeconds,
        wav: message.wav,
        mp3: message.mp3,
      };
      void saveSong(song)
        .then(() => renderSongs(job.id))
        .then(() => {
          if (!activeJob) document.querySelector(".song.fresh")?.scrollIntoView({ behavior: "smooth", block: "center" });
        });
      runNext();
      break;
    }
    case "cancelled":
      queue = [];
      finishAll();
      break;
    case "error":
      failJob(message.message);
      break;
  }
}

function failJob(message: string) {
  queue = [];
  finishAll();
  showError(message);
}

function finishAll() {
  activeJob = undefined;
  setBusy(false);
  updateFirstRunNote();
  void updateStorage();
  scheduleRelease();
}

// ---------- graphics memory ----------

// The fast engine path. Off until it has been checked against the original on real hardware.
const FAST_ENGINE = false;

/** Engine settings for this computer. `songgen:tuning` in localStorage overrides them when testing. */
function tuning(): Tuning {
  let override: Partial<Tuning> = {};
  try {
    override = JSON.parse(localStorage.getItem("songgen:tuning") ?? "{}") as Partial<Tuning>;
  } catch {
    /* ignore a malformed override */
  }
  return { tier: override.tier ?? memoryTier(), reference: override.reference ?? !FAST_ENGINE, fastOff: override.fastOff };
}

// The AI stays loaded between songs so the next one starts at once. It is let
// go after a while, sooner when the tab is in the background, so an idle tab
// never holds graphics memory that a game or another app could use.
const RELEASE_IDLE_MS = 10 * 60_000;
const RELEASE_HIDDEN_MS = 2 * 60_000;
let releaseTimer = 0;
function scheduleRelease() {
  window.clearTimeout(releaseTimer);
  if (!worker || activeJob) return;
  releaseTimer = window.setTimeout(
    () => {
      if (!activeJob) worker?.postMessage({ type: "release" } satisfies ToWorker);
    },
    document.hidden ? RELEASE_HIDDEN_MS : RELEASE_IDLE_MS,
  );
}
document.addEventListener("visibilitychange", scheduleRelease);

$<HTMLButtonElement>("cancel").addEventListener("click", () => {
  if (!activeJob) return;
  stageEl.textContent = "Stopping…";
  send({ type: "cancel" });
});

function setBusy(busy: boolean) {
  makeBtn.disabled = busy;
  makeBtn.textContent = busy ? "Making your song…" : "Make my song";
  progressEl.hidden = !busy;
  window.clearInterval(timer);
  if (busy) {
    timer = window.setInterval(renderTime, 1000);
    renderTime();
  }
}

// The meter moves 1:1 with real work: each stage reports its own units
// (layers of each composing step, slices of audio while rendering), and
// between reports it creeps forward at the pace the previous units took.
const STAGES: Record<string, { label: string; from: number; to: number }> = {
  starting: { label: "Getting ready", from: 0, to: 0.02 },
  conditioning: { label: "Reading your lyrics and sound", from: 0.02, to: 0.1 },
  sampling: { label: "Composing", from: 0.1, to: 0.72 },
  vae: { label: "Rendering the audio", from: 0.72, to: 0.99 },
  "encoding mp3": { label: "Saving the MP3", from: 0.99, to: 1 },
};

const meter = {
  shown: 0, // what the bar shows (never goes backwards)
  at: 0, // where the last report put us
  next: 0, // where the next report will put us
  reportedAt: 0,
  unitMs: 0, // how long one unit of the current stage takes
  key: "",
  units: 0,
  frame: 0,
};

function resetMeter() {
  Object.assign(meter, { shown: 0, at: 0, next: 0, reportedAt: performance.now(), unitMs: 0, key: "", units: 0 });
  meterEl.style.width = "1%";
}

function tickMeter() {
  meter.frame = 0;
  if (!activeJob) return;
  const elapsed = performance.now() - meter.reportedAt;
  // Without a measured pace yet, stay put rather than guess
  const pace = meter.unitMs > 0 ? Math.min(0.92, elapsed / meter.unitMs) : 0;
  const target = meter.at + (meter.next - meter.at) * pace;
  if (target > meter.shown) meter.shown = target;
  meterEl.style.width = `${Math.max(1, meter.shown * 100)}%`;
  meter.frame = requestAnimationFrame(tickMeter);
}

function report(key: string, from: number, to: number, units: number, total: number) {
  const now = performance.now();
  const span = (to - from) / Math.max(1, total);
  // Learn the pace from consecutive reports of the same stage
  if (key === meter.key && units > meter.units) {
    const perUnit = (now - meter.reportedAt) / (units - meter.units);
    meter.unitMs = meter.unitMs > 0 ? meter.unitMs * 0.6 + perUnit * 0.4 : perUnit;
  } else if (key !== meter.key) {
    meter.unitMs = 0;
  }
  meter.key = key;
  meter.units = units;
  meter.reportedAt = now;
  meter.at = from + span * Math.min(units, total);
  meter.next = Math.min(to, meter.at + span);
  if (meter.at > meter.shown) meter.shown = meter.at;
  if (!meter.frame) meter.frame = requestAnimationFrame(tickMeter);
}

function renderProgress(stage: string, completed: number, total: number) {
  const prefix = activeJob?.versionLabel ? `${activeJob.versionLabel}: ` : "";
  if (stage === "sampling" && total > 0) {
    samplingSteps = total;
    return; // step ends are covered by the per-layer reports
  }
  // The engine reports each composing step layer by layer ("dit.step.3")
  const step = /^dit\.step\.(\d+)/.exec(stage);
  if (step) {
    const stepNo = Number(step[1]);
    const steps = Math.max(samplingSteps, stepNo);
    const layers = Math.max(1, total);
    const sampling = STAGES.sampling!;
    stageEl.textContent = `${prefix}${sampling.label} (step ${stepNo} of ${steps})`;
    report("sampling", sampling.from, sampling.to, (stepNo - 1) * layers + completed, steps * layers);
    return;
  }
  const known = STAGES[stage];
  if (!known) return; // internal stage names never reach the page
  stageEl.textContent = `${prefix}${known.label}`;
  report(stage, known.from, known.to, completed, Math.max(1, total));
  // Audio slices only start once every download is done
  if (stage === "vae" && total > 1 && completed >= 1) {
    setupFinished = true;
    setupEl.hidden = true;
  }
}

// First-time setup gets its own bar so people can see the big download moving.
const setupEl = $<HTMLDivElement>("setup");
const setupFill = $<HTMLElement>("setup-fill");
const rateEl = $<HTMLSpanElement>("download-speed");
// Speed over the last few seconds, so it reads steadily instead of jumping
let speedSamples: { t: number; bytes: number }[] = [];
function renderSpeed() {
  const now = performance.now();
  speedSamples.push({ t: now, bytes: downloadedBytes });
  speedSamples = speedSamples.filter((s) => now - s.t <= 3000);
  const first = speedSamples[0]!;
  const seconds = (now - first.t) / 1000;
  if (seconds < 0.5) return;
  const mbps = (downloadedBytes - first.bytes) / seconds / 1e6;
  rateEl.textContent = mbps >= 0.1 ? `${mbps >= 10 ? Math.round(mbps) : mbps.toFixed(1)} MB/s` : "";
}
function renderDownload() {
  if (!activeJob || setupFinished || downloadedBytes < 5e6) {
    setupEl.hidden = true;
    return;
  }
  const approx = MODELS[activeJob.settings.model].approxBytes;
  const have = Math.min(approx, savedBefore + downloadedBytes);
  const percent = Math.min(99, Math.floor((have / approx) * 100));
  setupEl.hidden = false;
  setupFill.style.width = `${percent}%`;
  downloadEl.textContent = `One-time setup: ${percent}% (${formatGb(have)} of about ${formatGb(approx)}). Keep this tab open.`;
}

function renderTime() {
  if (!activeJob) return;
  const seconds = Math.round((performance.now() - activeJob.started) / 1000);
  timeEl.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function showError(text: string) {
  errorEl.textContent = text;
  errorEl.hidden = false;
}
function hideError() {
  errorEl.hidden = true;
}

window.addEventListener("beforeunload", (event) => {
  if (activeJob) event.preventDefault();
});

// ---------- song list ----------

let liveUrls: string[] = [];

function slug(text: string) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "song";
}
function clock(seconds: number) {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

async function renderSongs(freshId?: string) {
  const songs = await listSongs();
  playing?.audio.pause();
  playing = undefined;
  for (const url of liveUrls) URL.revokeObjectURL(url);
  liveUrls = [];
  songList.replaceChildren();
  songsEmpty.hidden = true;
  songsSection.hidden = songs.length === 0;

  for (const song of songs) {
    const li = document.createElement("li");
    li.className = song.id === freshId ? "song fresh" : "song";

    const info = document.createElement("div");
    const title = document.createElement("h3");
    title.textContent = song.title;
    const meta = document.createElement("p");
    meta.className = "meta";
    const style = song.settings.style.trim() || (song.settings.instrumental ? "Instrumental" : "Pop");
    meta.textContent = `${clock(song.durationSeconds)}, ${style.length > 70 ? `${style.slice(0, 69)}…` : style}`;
    meta.title = `Seed ${song.seed}`;
    info.append(title, meta);

    const mp3Url = URL.createObjectURL(song.mp3);
    const wavUrl = URL.createObjectURL(song.wav);
    liveUrls.push(mp3Url, wavUrl);
    const player = createPlayer(mp3Url, song.durationSeconds, song.title);

    const actions = document.createElement("div");
    actions.className = "actions";
    const name = `${slug(song.title)}-${song.seed}`;
    actions.append(
      downloadLink("Download MP3", mp3Url, `${name}.mp3`),
      downloadLink("WAV", wavUrl, `${name}.wav`),
      actionButton("Make another version", () =>
        startJobs([{ id: crypto.randomUUID(), settings: song.settings, seed: randomSeed(), versionLabel: "" }]),
      ),
      actionButton("Edit and try again", () => {
        writeSettings(song.settings);
        form.scrollIntoView({ behavior: "smooth", block: "start" });
        lyricsEl.focus({ preventScroll: true });
      }),
      actionButton("Delete", () => void deleteSong(song.id).then(() => renderSongs()), "delete"),
    );

    li.append(info, player, actions);
    songList.append(li);
  }
}

// A themed player instead of the browser's default one. Only one song plays at a time.
let playing: { audio: HTMLAudioElement; button: HTMLButtonElement } | undefined;
const PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>';

function createPlayer(src: string, duration: number, title: string): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "player";
  const audio = new Audio();
  audio.preload = "metadata";
  audio.src = src;

  const button = document.createElement("button");
  button.type = "button";
  button.className = "play";
  button.innerHTML = PLAY_ICON;
  button.setAttribute("aria-label", `Play ${title}`);

  const seek = document.createElement("input");
  seek.type = "range";
  seek.className = "seek";
  seek.min = "0";
  seek.max = "1000";
  seek.value = "0";
  seek.setAttribute("aria-label", "Position in song");

  const time = document.createElement("span");
  time.className = "ptime";
  const total = () => (Number.isFinite(audio.duration) ? audio.duration : duration);
  const paint = () => {
    const fraction = total() > 0 ? audio.currentTime / total() : 0;
    seek.value = String(Math.round(fraction * 1000));
    seek.style.setProperty("--p", `${fraction * 100}%`);
    time.textContent = `${clock(audio.currentTime)} / ${clock(total())}`;
  };
  paint();

  const setIcon = (isPlaying: boolean) => {
    button.innerHTML = isPlaying ? PAUSE_ICON : PLAY_ICON;
    button.setAttribute("aria-label", `${isPlaying ? "Pause" : "Play"} ${title}`);
  };
  button.addEventListener("click", () => {
    if (audio.paused) {
      if (playing && playing.audio !== audio) playing.audio.pause();
      playing = { audio, button };
      void audio.play();
    } else {
      audio.pause();
    }
  });
  audio.addEventListener("play", () => setIcon(true));
  audio.addEventListener("pause", () => setIcon(false));
  audio.addEventListener("ended", () => {
    audio.currentTime = 0;
    setIcon(false);
    paint();
  });
  audio.addEventListener("timeupdate", paint);
  audio.addEventListener("loadedmetadata", paint);
  seek.addEventListener("input", () => {
    audio.currentTime = (Number(seek.value) / 1000) * total();
    paint();
  });

  wrap.append(button, seek, time);
  return wrap;
}

function downloadLink(text: string, href: string, filename: string) {
  const a = document.createElement("a");
  a.textContent = text;
  a.href = href;
  a.download = filename;
  return a;
}
function actionButton(text: string, onClick: () => void, className = "") {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = text;
  if (className) button.className = className;
  button.addEventListener("click", onClick);
  return button;
}

// Light / dark switch, remembered in this browser
const themeBtn = $<HTMLButtonElement>("theme-btn");
function applyTheme(theme: "light" | "dark") {
  document.documentElement.dataset.theme = theme;
  themeBtn.setAttribute("aria-label", theme === "dark" ? "Switch to light mode" : "Switch to dark mode");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#0e0f1d" : "#ffffff");
}
applyTheme(document.documentElement.dataset.theme === "dark" ? "dark" : "light");
themeBtn.addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(next);
  try {
    localStorage.setItem("theme", next);
  } catch {
    /* private mode: the switch still works for this visit */
  }
});

void checkGpu();
void checkSetup();
void renderSongs();
void updateStorage();
