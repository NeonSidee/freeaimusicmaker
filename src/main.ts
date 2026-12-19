import "@fontsource-variable/bricolage-grotesque/opsz.css";
import "@fontsource-variable/instrument-sans";
import { startTranslating } from "./i18n/translate";
startTranslating();
import { inspectWebGpuSupport } from "@zeon.net/ace-step-webgpu";
import { attachHeard, attachMp3, deleteSong, listSongs, renameSong, saveSong, titleFor, type SavedSong } from "./history";
import type { WordsReply, WordsRequest } from "./words.worker";
import type { Mp3Reply, Mp3Request } from "./mp3.worker";
import { CACHE_NAME } from "./cache";
import { EXAMPLES, nextExample } from "./examples";
import { describeSound } from "./sound";
import { alignWords, detectLanguage, lyricParts, singingSeconds, type HeardWord, type Voiced } from "./lyrics";
import { MODELS, PLANNER_APPROX_BYTES, PLANNER_EXTRA_BYTES, PLANNER_MARKER, SHARED_APPROX_BYTES, formatGb, type ModelId } from "./models";
import type { FromWorker, SongSettings, ToWorker, Tuning } from "./protocol";
import { isPhone, memoryTier, rememberTier, rendererName } from "./tier";
import { track } from "./track";

// Phones and tablets get a lighter way of working (see "phones" further down)
const PHONE = isPhone();
const FLASH_OPEN = false;
if (new URLSearchParams(location.search).has("flash")) localStorage.setItem("songgen:flashtest", "1");
const PHONE_MAX_SECONDS = 120;
// Measured: Whisper encoder 425 MB + decoder 334 MB + tokenizer, and the voice separator 181 MB
const WORDS_BYTES = 0.942e9;
document.documentElement.classList.toggle("is-phone", PHONE);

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
const planEl = $<HTMLInputElement>("plan");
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
const storageTextEl = $<HTMLSpanElement>("storage-text");
const storageSizeEl = $<HTMLSpanElement>("storage-size");
const errorDetailsEl = $<HTMLDetailsElement>("error-details");
const errorDetailsText = $<HTMLParagraphElement>("error-details-text");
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
const noLanguage = new Option("None", "");
noLanguage.hidden = true;
languageEl.add(noLanguage);
languageEl.value = "en";
let languageShown = "en"; // what it goes back to when there are words again
// Once someone picks a language by hand, the words no longer change it
let languagePicked = false;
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
  detail.textContent = PHONE && model.id === "standard" ? "Free, and made right here on this device. Takes a few minutes on a phone." : model.detail;
  label.append(input, name, detail);
  if (model.id === "flash") {
    label.id = "flash-option";
    const ok = flashSupported();
    if (!FLASH_OPEN && localStorage.getItem("songgen:flashtest") !== "1") label.hidden = true;
    if (!ok) {
      input.disabled = true;
      label.classList.add("is-soon");
      detail.textContent = PHONE ? "Not on phones yet. Use a computer with Chrome or Edge." : "Needs a newer Chrome or Edge on a computer.";
    } else if (localStorage.getItem("songgen:model") === "flash") {
      input.checked = true;
    }
  }
  if (model.id === "hq") {
    // Coming later as Premium: shown, not choosable, with a waitlist
    input.disabled = true;
    label.classList.add("is-soon");
    name.innerHTML = `High Quality <em class="soon">Premium, coming soon</em>`;
    detail.innerHTML =
      "Richer, fuller sound and much faster songs. We make them for you on our powerful cloud servers, so it works on any phone or computer, with nothing to download.<br>Leave your email and we'll tell you when it's ready.";
    label.append(waitlistForm());
  }
  modelOptions.append(label);
}

function waitlistForm(): HTMLElement {
  const box = document.createElement("div");
  box.className = "waitlist";
  const done = () => {
    box.replaceChildren();
    const thanks = document.createElement("p");
    thanks.className = "waitlist-done";
    thanks.textContent = "You're on the list. We'll email you when it's ready.";
    box.append(thanks);
  };
  if (localStorage.getItem("songgen:waitlist") === "1") {
    done();
    return box;
  }
  const email = document.createElement("input");
  email.type = "email";
  email.placeholder = "you@example.com";
  email.autocomplete = "email";
  email.setAttribute("aria-label", "Email for the High Quality waitlist");
  // A field people never see; bots fill it in
  const trap = document.createElement("input");
  trap.type = "text";
  trap.tabIndex = -1;
  trap.autocomplete = "off";
  trap.className = "waitlist-trap";
  trap.setAttribute("aria-hidden", "true");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "waitlist-btn";
  button.textContent = "Notify me";
  const note = document.createElement("p");
  note.className = "waitlist-note";
  note.textContent = "Only used to tell you about this.";
  const send = async () => {
    const value = email.value.trim();
    if (!email.checkValidity() || !value.includes("@")) {
      note.textContent = "That email doesn't look right.";
      email.focus();
      return;
    }
    button.disabled = true;
    button.textContent = "Saving…";
    try {
      const response = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: value, website: trap.value, source: "hq" }),
      });
      if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { error?: string }).error ?? "failed");
      localStorage.setItem("songgen:waitlist", "1");
      track("waitlist");
      done();
    } catch (error) {
      note.textContent = error instanceof Error && error.message !== "failed" ? error.message : "That didn't go through. Try again in a moment.";
      button.disabled = false;
      button.textContent = "Notify me";
    }
  };
  button.addEventListener("click", () => void send());
  email.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault(); // not the song form
      void send();
    }
  });
  const row = document.createElement("div");
  row.className = "waitlist-row";
  row.append(email, button);
  box.append(row, trap, note);
  return box;
}

function selectedModel(): ModelId {
  // High quality is not available yet, whatever an older song was made with
  const picked = document.querySelector<HTMLInputElement>('input[name="model"]:checked')?.value;
  return picked === "flash" && flashSupported() ? "flash" : "standard";
}

/** Flash needs WebAssembly that can wait on the graphics card (JSPI) and 64-bit memory, which only newer Chrome and Edge have. */
function flashSupported(): boolean {
  if (PHONE) return false;
  // Hidden until it has been tested on real computers: ?flash turns it on in this browser
  if (!FLASH_OPEN && localStorage.getItem("songgen:flashtest") !== "1") return false;
  try {
    if (!("Suspending" in WebAssembly)) return false;
    // A tiny module with 64-bit memory: only browsers that can load the Flash files accept it
    return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 5, 3, 1, 4, 1]));
  } catch {
    return false;
  }
}

const PLAN_NAME = "Strict";
type Part = ModelId | "shared" | "planner";
const readyKey = (part: ModelId | "planner") => `songgen:ready:${part}`;
// What a first-time setup downloads, piece by piece. Every quality level uses
// the shared pieces; the lyrics helper is only fetched when its switch is on.
const PART_BYTES: Record<Part, number> = {
  standard: MODELS.standard.approxBytes - SHARED_APPROX_BYTES,
  flash: MODELS.flash.approxBytes,
  hq: MODELS.hq.approxBytes - SHARED_APPROX_BYTES,
  shared: SHARED_APPROX_BYTES,
  planner: PLANNER_APPROX_BYTES,
};
const saved: Record<Part, number> = { standard: 0, flash: 0, hq: 0, shared: 0, planner: 0 };
const setupDone: Record<ModelId, boolean> = { standard: false, flash: false, hq: false };

function partOf(key: string): Part {
  if (key.includes(PLANNER_MARKER)) return "planner";
  if (key.includes("acestep-v15-xl-turbo")) return "hq";
  if (key.includes("/acestep-v15-turbo@")) return "standard";
  return "shared";
}

/** Bytes of each piece saved in this browser, summed from the saved ranges. */
async function readSaved(): Promise<Record<Part, number>> {
  const found: Record<Part, number> = { standard: 0, flash: 0, hq: 0, shared: 0, planner: 0 };
  // Flash keeps its files in the browser's private file storage, whole or partly fetched
  try {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("ace-music-v1-flash");
    for await (const handle of (dir as unknown as { values(): AsyncIterable<FileSystemFileHandle> }).values()) {
      if (handle.kind === "file") found.flash += (await handle.getFile()).size;
    }
  } catch {
    /* nothing saved */
  }
  try {
    if (!(await caches.has(CACHE_NAME))) return found;
    for (const request of await (await caches.open(CACHE_NAME)).keys()) {
      const key = decodeURIComponent(request.url);
      const range = /@(\d+)-(\d+)$/.exec(key);
      if (range) found[partOf(key)] += Number(range[2]) - Number(range[1]);
    }
  } catch {
    /* storage unavailable: nothing counts as saved */
  }
  return found;
}

/**
 * How much of a piece is still to download. A piece is complete when nearly
 * all of it is saved, or when a song was finished with it before and most of
 * it is still here (the sizes above are estimates).
 */
function missing(part: Part): number {
  const have = saved[part];
  const size = PART_BYTES[part];
  const finished = part !== "shared" && localStorage.getItem(readyKey(part)) === "1";
  if (have >= size * 0.97 || (finished && have >= size * 0.5)) return 0;
  // The sizes are estimates: a few tens of MB short is the estimate being off, not a download left
  if (have > 0 && size - have < 80e6) return 0;
  return Math.max(size * 0.03, size - have);
}

/** The lyrics helper only works on songs that have words to sing. */
const planWanted = () => !PHONE && selectedModel() !== "flash" && planEl.checked && !instrumentalEl.checked && lyricsEl.value.trim() !== "";

function setupNeeds(model: ModelId, plan: boolean) {
  // Flash brings everything it needs in its own files
  if (model === "flash") return { main: missing("flash"), planner: 0, total: missing("flash") };
  const main = missing(model) + missing("shared");
  // The extra part of the music model travels with the helper
  const planner = plan && missing("planner") > 0 ? missing("planner") + PLANNER_EXTRA_BYTES : 0;
  return { main, planner, total: main + planner };
}

async function checkSetup() {
  Object.assign(saved, await readSaved());
  setupKnown = true;
  for (const id of Object.keys(MODELS) as ModelId[]) {
    setupDone[id] = setupNeeds(id, false).total === 0;
    // People clear site data and browsers evict storage: forget a setup that is gone
    if (saved[id] < PART_BYTES[id] * 0.5) localStorage.removeItem(readyKey(id));
  }
  if (saved.planner < PART_BYTES.planner * 0.5) localStorage.removeItem(readyKey("planner"));
  updateFirstRunNote();
  updatePlanHint();
  void updateStorage();
}

// Only shown while there is still something to download for the song as set up.
// Nothing is said about downloads until we've looked at what's already saved,
// so a returning visitor never sees the note flash up and vanish
let setupKnown = false;

function updateFirstRunNote() {
  if (!setupKnown) {
    firstRunEl.hidden = true;
    return;
  }
  const need = setupNeeds(selectedModel(), planWanted());
  firstRunEl.hidden = need.total === 0 || Boolean(activeJob);
  // Rounded first, so the parts add up to the total shown
  const gb = (bytes: number) => Math.round(bytes / 1e8) / 10;
  // The words that light up as they're sung come with the first download
  const words = PHONE || localStorage.getItem("songgen:wordsReady") === "1" ? 0 : WORDS_BYTES;
  const main = gb(need.main + (need.main > 0 ? words : 0)), extra = gb(need.planner);
  const lines: string[] = [];
  if (need.main > 0 && PHONE) lines.push(`The first song needs a one-time download (about ${main.toFixed(1)} GB), so use Wi-Fi.`, "On a phone a song takes a few minutes. Keep this page open.");
  else if (need.main > 0) lines.push(`The first song needs a one-time download (about ${main.toFixed(1)} GB), so it takes a few extra minutes.`, "After that, songs start straight away.");
  else if (PHONE && !activeJob) {
    // Always worth saying on a phone, where every song is slow
    firstRunEl.hidden = false;
    lines.push("On a phone a song takes a few minutes. Keep this page open.");
  }
  if (need.planner > 0) {
    lines.push(
      need.main > 0
        ? `"${PLAN_NAME}" is on, which adds about ${extra.toFixed(1)} GB more (${(main + extra).toFixed(1)} GB in total), and songs with it take a few times longer to make.`
        : `"${PLAN_NAME}" needs an additional one-time download (about ${extra.toFixed(1)} GB), and songs with it take a few times longer to make.`,
    );
  }
  const text = lines.join("\n");
  firstRunEl.textContent = text;
}
modelOptions.addEventListener("change", () => {
  localStorage.setItem("songgen:model", selectedModel());
  updateFirstRunNote();
  warmed = false;
});

// ---------- "Stick to my lyrics" ----------

function updatePlanHint() {
  // The hint stays short; the download and the extra time are explained under the button
  $("plan-chip").classList.toggle("is-off", instrumentalEl.checked);
  planEl.disabled = instrumentalEl.checked;
}
// Off every time the page opens; it is a choice for this song, not remembered
planEl.checked = false;
localStorage.removeItem("songgen:strict");
planEl.addEventListener("change", () => {
  track("plan", { on: planEl.checked });
  updateFirstRunNote();
});
updatePlanHint();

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
const sheetEl = lyricsEl.closest<HTMLElement>(".sheet")!;
const lyricsEmpty = () => lyricsEl.value.trim() === "";

function syncInstrumental() {
  const on = instrumentalEl.checked;
  languageEl.disabled = on;
  if (on) {
    if (languageEl.value !== "") languageShown = languageEl.value;
    languageEl.value = "";
  } else if (languageEl.value === "") languageEl.value = languageShown;
  sheetEl.classList.toggle("is-instrumental", on && !lyricsEmpty());
}
function autoInstrumental() {
  instrumentalEl.checked = lyricsEmpty();
  syncInstrumental();
  lyricsChanged();
}

// ---------- helping the words fit ----------

// The four lengths on offer. Lyrics set a floor: the words have to fit, so
// lengths that are too short switch off, and the first one left becomes the
// shortest length that fits ("30 s" turns into "44 s").
const LENGTHS = [30, 60, 120, 180];
const lengthInputs = [...form.querySelectorAll<HTMLInputElement>('input[name="length"]')];
const lengthNote = $<HTMLParagraphElement>("length-note");
const chosenLength = () => Number(lengthInputs.find((input) => input.checked)?.value ?? 60);
let wantedLength = 0; // the slot the person picked; the shortest that fits until they pick

function lengthName(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const rest = seconds % 60;
  return rest === 0 ? `${seconds / 60} min` : `${Math.floor(seconds / 60)} min ${rest} s`;
}

function updateLengths() {
  const bpm = Number.parseInt(bpmEl.value, 10);
  const raw = instrumentalEl.checked ? 0 : singingSeconds(lyricsEl.value, Number.isFinite(bpm) ? bpm : undefined);
  // Whole seconds under a minute, steps of five above
  const need = raw <= 60 ? Math.ceil(raw) : Math.ceil(raw / 5) * 5;
  const longest = PHONE ? PHONE_MAX_SECONDS : LENGTHS[LENGTHS.length - 1]!;
  // The slot that carries the floor: the longest standard length the words don't fit in
  let floorSlot = -1;
  if (need > LENGTHS[0]! && need < longest) {
    if (!LENGTHS.includes(need)) LENGTHS.forEach((seconds, slot) => { if (seconds < need) floorSlot = slot; });
  }
  let first = 0;
  lengthInputs.forEach((input, slot) => {
    const standard = LENGTHS[slot]!;
    const seconds = slot === floorSlot ? need : standard;
    const tooShort = seconds < Math.min(need, longest);
    const tooLong = seconds > longest;
    input.value = String(seconds);
    input.disabled = tooShort || tooLong;
    input.closest("label")!.hidden = tooLong;
    input.nextElementSibling!.textContent = lengthName(seconds);
    if (tooShort) first = slot + 1;
  });
  const pick = Math.min(Math.max(wantedLength, first), LENGTHS.filter((seconds) => seconds <= longest).length - 1);
  lengthInputs.forEach((input, slot) => (input.checked = slot === pick));
  if (need > longest) {
    lengthNote.textContent = `These words need more than ${lengthName(longest)}, so some lines may get skipped. Shorter lyrics work best.`;
  }
  lengthNote.hidden = need <= longest;
}
lengthInputs.forEach((input, slot) =>
  input.addEventListener("change", () => {
    if (input.checked) wantedLength = slot;
  }),
);
bpmEl.addEventListener("input", updateLengths);

// The vocal language follows the words as they're typed (English when it
// can't tell), until the person picks one themselves.
function matchLanguage() {
  if (languagePicked || languageEl.disabled) return;
  languageEl.value = detectLanguage(lyricsEl.value) ?? "en";
}
languageEl.addEventListener("change", () => {
  languagePicked = true;
});

function lyricsChanged() {
  updatePlanHint();
  matchLanguage();
  updateLengths();
  updateFirstRunNote();
}
lyricsEl.addEventListener("input", autoInstrumental);

// The lyrics and Sound boxes grow to fit what is in them, so there is only ever
// one thing to scroll: the page. Values set by code (examples, Edit) count too.
function fitTextarea(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight + (el.offsetHeight - el.clientHeight)}px`;
}
for (const el of [lyricsEl, styleEl]) {
  const own = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!;
  Object.defineProperty(el, "value", {
    get: () => own.get!.call(el) as string,
    set: (text: string) => {
      own.set!.call(el, text);
      requestAnimationFrame(() => fitTextarea(el));
    },
  });
  el.addEventListener("input", () => fitTextarea(el));
  requestAnimationFrame(() => fitTextarea(el));
}
window.addEventListener("resize", () => [lyricsEl, styleEl].forEach(fitTextarea));
instrumentalEl.addEventListener("change", () => {
  queueMicrotask(lyricsChanged);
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
// The words the music AI knows best are English, whatever language the page is in
const chipWord = (chip: HTMLButtonElement) => (chip.dataset.word ?? chip.textContent!).replace(/&amp;/g, "&");
function syncChips() {
  const parts = styleEl.value.split(",").map((p) => p.trim().toLowerCase());
  for (const chip of chips) chip.setAttribute("aria-pressed", String(parts.includes(chipWord(chip).toLowerCase())));
}
for (const chip of chips) {
  chip.addEventListener("click", () => {
    const word = chipWord(chip);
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
  track("example");
  const example = nextExample();
  // A sound the person wrote themselves stays; one an example put there (or none) is replaced
  const current = styleEl.value.trim();
  if (current === "" || EXAMPLES.some((known) => known.style === current)) styleEl.value = example.style;
  lyricsEl.value = example.lyrics;
  autoInstrumental();
  syncChips();
});

// ---------- graphics card check ----------

let gpuSupported = false;
// What the graphics check found, shown again (not replaced) when someone presses Make anyway
let gpuProblem: [string, string] | null = null;
async function checkGpu() {
  const ua = navigator.userAgent;
  const mobile = PHONE;
  // Chrome, Edge and their relatives are where this is known to work well
  const chromium = /Chrome\/\d+/.test(ua);
  const browserAdvice = "Open this page in Chrome or Edge on a computer.";
  if (!(navigator as Navigator & { gpu?: GPU }).gpu) {
    showError(
      mobile
        ? "This phone's browser can't make songs yet. Update it, or open this page on a computer."
        : `This browser can't make songs yet. ${browserAdvice}`,
      `The browser has no graphics API for this (navigator.gpu is missing). ${ua}`,
    );
    track("gpu", { ok: false, reason: mobile ? "Phone or tablet" : "No WebGPU in browser", renderer: rendererName() || undefined });
    return;
  }
  try {
    let report = await inspectWebGpuSupport({ powerPreference: "high-performance" });
    // Some systems only hand out a graphics adapter when no preference is given
    if (!report.supported && /No WebGPU adapter/i.test(report.reasons.join(" "))) report = await inspectWebGpuSupport({});
    if (!report.supported) {
      const reasons = report.reasons.join(" ");
      const noGraphics = /No WebGPU adapter|requestAdapter failed|does not expose/i.test(reasons);
      // No adapter is a browser or settings problem, not an old graphics card.
      // If plain web graphics (WebGL) work, acceleration is on and the browser has just
      // ruled this graphics card out for WebGPU (old driver, or not supported yet).
      const webgl = (() => {
        try {
          return !!document.createElement("canvas").getContext("webgl2");
        } catch {
          return false;
        }
      })();
      // A software stand-in for graphics (no real card): a virtual or remote computer, or a bot
      const softGpu = /SwiftShader|llvmpipe|Basic Render Driver|softpipe/i.test(rendererName() || "");
      // Software graphics on Windows with no driver at all: remote desktop or a virtual machine
      const remote = /Basic Render Driver/i.test(rendererName() || "");
      // Linux with a real card: the browser ships with this switched off for most cards
      const linuxOff = !softGpu && noGraphics && chromium && webgl && /Linux/.test(ua) && !/Android/.test(ua) && /Direct3D/i.test(rendererName() || "") === false;
      const message = remote && !mobile
        ? "Windows isn't using this computer's graphics card right now, so songs can't be made. Install or update the graphics driver (through Windows Update or from your card maker's website) and restart the computer. On a remote desktop or virtual computer, open this page on the computer itself instead."
        : linuxOff
        ? "On Linux, this browser keeps the needed graphics feature switched off for this graphics card. Type chrome://flags in the address bar, turn on “Unsafe WebGPU Support” and “Vulkan”, restart the browser and come back."
        : softGpu && !mobile
        ? "The browser isn't using this computer's graphics card. Turn on “Use graphics acceleration when available” in the browser's settings and restart it. On a remote desktop or virtual computer, open this page on the computer itself instead."
        : mobile
        ? "This phone can't make songs here yet. Update its browser, or open this page on a computer."
        : !noGraphics
        ? "This computer's graphics card is too old to make songs here. A computer with a newer graphics card will work."
        : chromium && webgl
          ? "This browser doesn't support this computer's graphics card for making songs yet. Update the browser and your graphics driver, then come back."
          : chromium
          ? "Graphics acceleration is turned off in this browser, so it can't make songs. Turn on “Use graphics acceleration when available” in the browser's settings, restart the browser and come back. If it's already on, update the browser and your graphics driver."
          : `This browser can't make songs on this computer yet. ${browserAdvice}`;
      gpuProblem = [message, `${reasons} ${report.adapter?.label ?? ""} ${ua}`];
      showError(...gpuProblem);
      track("gpu", {
        ok: false,
        reason: linuxOff
          ? "Linux: browser has it switched off"
          : remote
          ? "No graphics driver in use (or remote desktop)"
          : softGpu
          ? "No real graphics card (acceleration off, or a bot)"
          : mobile
          ? noGraphics ? "Phone browser has no WebGPU" : "Phone graphics too weak"
          : noGraphics ? (chromium ? (webgl ? "Graphics card not supported by browser" : "Graphics acceleration off") : "No adapter") : "Card too old",
        webgl,
        soft: softGpu || undefined,
        detail: reasons.slice(0, 200),
        vendor: report.adapter?.vendor || undefined,
        renderer: rendererName() || undefined,
      });
      return;
    }
    gpuSupported = true;
    track("gpu", {
      ok: true,
      vendor: report.adapter?.vendor || undefined,
      arch: report.adapter?.architecture || undefined,
      renderer: rendererName() || undefined,
      tier: memoryTier(),
      f16: report.optionalFeatures.includes("shader-f16"),
      phone: PHONE || undefined,
      maxBufferMb: PHONE ? Math.round((report.reportedLimits.maxBufferSize ?? 0) / 1e6) : undefined,
    });
    reportLastCrash();
  } catch (error) {
    showError(
      mobile ? "This phone's browser couldn't get ready to make songs. Update it, or open this page on a computer." : `This browser couldn't get ready to make songs. ${browserAdvice}`,
      `${error instanceof Error ? error.message : String(error)} ${ua}`,
    );
    track("gpu", { ok: false, reason: "Check failed", detail: String(error).slice(0, 200) });
  }
}

// Says what is saved on this device and offers to delete it. Shown whenever
// there is something saved, including a setup that was interrupted.
let deleting = false;
async function updateStorage() {
  if (deleting) return;
  try {
    Object.assign(saved, await readSaved());
    const bytes = saved.standard + saved.hq + saved.shared + saved.planner + (await wordsCacheBytes());
    const any = bytes > 20e6;
    storageLineEl.hidden = !any;
    if (!any) return;
    const ready = Object.values(setupDone).some(Boolean);
    storageSizeEl.textContent = `${formatGb(bytes)} saved`;
    storageTextEl.textContent = ready
      ? `The music AI is saved on this ${PHONE ? "phone" : "computer"}, so songs start quickly. Delete it to free the space; it downloads again next time.`
      : `Part of the music AI is saved on this ${PHONE ? "phone" : "computer"}. The download carries on from there. Delete it to free the space.`;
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

// Flash runs in its own worker, with its own files
let flashWorker: Worker | undefined;
function getFlashWorker(): Worker {
  if (!flashWorker) {
    flashWorker = new Worker(new URL("./flash.worker.ts", import.meta.url), { type: "module" });
    flashWorker.onmessage = (event: MessageEvent<FromWorker>) => onWorkerMessage(event.data);
    flashWorker.onerror = (event) => {
      console.error(event);
      onWorkerMessage({ type: "error", jobId: activeJob?.id ?? "", message: "Flash stopped unexpectedly." });
    };
  }
  return flashWorker;
}
const sendTo = (model: ModelId, message: ToWorker) => (model === "flash" ? getFlashWorker() : getWorker()).postMessage(message);

const clearBtn = $<HTMLButtonElement>("clear-cache");
clearBtn.addEventListener("click", () => {
  if (activeJob || deleting) return;
  deleting = true;
  clearBtn.disabled = true;
  track("delete_cache");
  storageSizeEl.textContent = "Deleting…";
  for (const model of Object.keys(MODELS)) localStorage.removeItem(readyKey(model as ModelId));
  localStorage.removeItem(readyKey("planner"));
  send({ type: "clearCache" });
  if (flashSupported()) getFlashWorker().postMessage({ type: "clearCache" } satisfies ToWorker);
  // The words helper is saved by its own library, in its own place
  localStorage.removeItem(WORDS_KEY);
  wordsWorker?.terminate();
  wordsWorker = undefined;
  void caches.delete(WORDS_CACHE).catch(() => {});
  for (const node of songNodes.values()) node.words?.refresh();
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
let setupBytes = 0; // the size of everything this song's setup needs
let setupOnlyPlanner = false; // only the lyrics helper is still to download
let lastByteAt = 0;
let reached99At = 0;
let setupStartedAt = 0;
let samplingSteps = 8;

function readSettings(): SongSettings {
  const bpm = Number.parseInt(bpmEl.value, 10);
  const seed = Number.parseInt(seedEl.value, 10);
  return {
    style: styleEl.value,
    lyrics: lyricsEl.value,
    instrumental: instrumentalEl.checked,
    durationSeconds: PHONE ? Math.min(chosenLength(), PHONE_MAX_SECONDS) : chosenLength(),
    language: languageEl.value || "en",
    bpm: Number.isFinite(bpm) ? Math.min(220, Math.max(40, bpm)) : undefined,
    keyscale: keyEl.value || undefined,
    seed: Number.isFinite(seed) && seed >= 0 ? seed : undefined,
    fast: speedEl.value === "fast",
    model: selectedModel(),
    plan: planWanted(),
  };
}

// In the terms line only the word for "terms" takes the link colour, in whichever language
{
  const link = document.querySelector<HTMLAnchorElement>(".terms-link");
  const words = ["terms", "условията", "podmínkami", "vilkårene", "Bedingungen", "όρους", "términos", "tingimustega",
    "käyttöehdot", "conditions", "शर्तें", "uvjete", "feltételeket", "ketentuannya", "termini", "利用規約", "이용 약관",
    "sąlygomis", "noteikumiem", "voorwaarden", "warunki", "termos", "termenii", "условия", "podmienkami", "pogoje",
    "villkoren", "şartları", "умови", "使用条款"];
  const text = link?.firstChild;
  if (link && text?.nodeType === Node.TEXT_NODE) {
    const value = text.textContent ?? "";
    const word = words.find((w) => value.includes(w));
    if (word) {
      const at = value.lastIndexOf(word);
      const mark = document.createElement("span");
      mark.className = "terms-word";
      mark.textContent = word;
      link.replaceChildren(value.slice(0, at), mark, value.slice(at + word.length).replace(/^[.。।]$/, ""));
    }
  }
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

function startJobs(jobs: Omit<Job, "started">[], source = "form") {
  const first = jobs[0];
  if (first) {
    const st = first.settings;
    track("make", {
      source,
      seconds: st.durationSeconds,
      model: st.model,
      fast: st.fast,
      instrumental: st.instrumental || st.lyrics.trim() === "",
      language: st.language,
      lines: st.lyrics.split("\n").filter((line) => line.trim() && !/^\[.*\]$/.test(line.trim())).length,
      style: st.style.trim().slice(0, 120),
      plan: st.plan === true,
      versions: jobs.length,
      blocked: !gpuSupported,
    });
  }
  jobs = jobs.map((job) => (job.settings.model !== "hq" ? job : { ...job, settings: { ...job.settings, model: "standard" } }));
  if (!gpuSupported) {
    if (gpuProblem) showError(...gpuProblem);
    else showError("This browser or computer can't make songs. See the note at the top of the page.");
    errorEl.scrollIntoView({ behavior: "smooth", block: "center" });
    errorEl.classList.remove("nudge");
    void errorEl.offsetWidth;
    errorEl.classList.add("nudge");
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
  void keepAwake(true);
  trail("starting");
  downloadedBytes = 0;
  savedBefore = 0;
  setupFinished = false;
  speedSamples = [];
  rateEl.textContent = "";
  samplingSteps = next.settings.fast ? 4 : 8;
  // Count what is already saved of this song's pieces, so the bar resumes
  const parts: Part[] = next.settings.model === "flash" ? ["flash"] : [next.settings.model, "shared", ...(next.settings.plan ? (["planner"] as const) : [])];
  setupBytes = parts.reduce((sum, part) => sum + PART_BYTES[part], 0) + (next.settings.plan ? PLANNER_EXTRA_BYTES : 0);
  setupOnlyPlanner = false;
  lastByteAt = performance.now();
  reached99At = 0;
  void readSaved().then((found) => {
    Object.assign(saved, found);
    savedBefore = parts.reduce((sum, part) => sum + Math.min(PART_BYTES[part], found[part]), 0);
    setupOnlyPlanner = next.settings.plan === true && setupNeeds(next.settings.model, false).total === 0;
    renderDownload();
  });
  renderDownload();
  setBusy(true);
  firstRunEl.hidden = true;
  resetMeter();
  renderProgress("starting", 0, 1);
  window.clearTimeout(releaseTimer);
  sendTo(next.settings.model, { type: "generate", jobId: next.id, settings: next.settings, seed: next.seed, tuning: tuning() });
}

function onWorkerMessage(message: FromWorker) {
  if (message.type === "cacheCleared") {
    storageSizeEl.textContent = "Deleted";
    window.setTimeout(() => {
      deleting = false;
      clearBtn.disabled = false;
      void checkSetup();
    }, 1500);
    return;
  }
  if (message.type === "deviceLost") return; // only sent while idle; the next song starts clean
  if (message.type === "tier") {
    if (!testing) rememberTier(message.tier);
    return;
  }
  if (message.type === "engine") {
    if (!testing && !message.passing) rememberReferenceEngine(message.reason);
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
      if (downloadedBytes < 5e6 && message.loadedBytes >= 5e6) {
        setupStartedAt = performance.now();
        track("setup_start", { model: activeJob.settings.model, savedMB: Math.round(savedBefore / 1e6) });
      }
      downloadedBytes = message.loadedBytes;
      lastByteAt = performance.now();
      renderDownload();
      renderSpeed();
      break;
    case "done": {
      const job = activeJob;
      const profile = (window as unknown as { __profile?: { mode?: string; totalMs?: number } }).__profile;
      track("done", {
        seconds: job.settings.durationSeconds,
        model: job.settings.model,
        ms: Math.round(performance.now() - job.started),
        firstRun: downloadedBytes > 5e6,
        plan: job.settings.plan === true,
        setupMB: Math.round(downloadedBytes / 1e6),
        mode: profile?.mode,
      });
      localStorage.removeItem("songgen:crashes");
      localStorage.setItem(readyKey(job.settings.model), "1");
      if (job.settings.plan) localStorage.setItem(readyKey("planner"), "1");
      setupDone[job.settings.model] = true;
      const song: SavedSong = {
        id: job.id,
        createdAt: Date.now(),
        title: titleFor(job.settings),
        settings: job.settings,
        seed: message.seed,
        durationSeconds: message.durationSeconds,
        wav: message.wav,
        makeMs: Math.round(performance.now() - job.started),
        withDownload: downloadedBytes > 5e6 || undefined,
      };
      void makeMp3(song);
      queueWords(song);
      void saveSong(song)
        .then(() => renderSongs(job.id))
        .then(() => {
          if (!activeJob) document.querySelector(".song.fresh")?.scrollIntoView({ behavior: "smooth", block: "center" });
        });
      runNext();
      break;
    }
    case "cancelled":
      track("cancel", { seconds: activeJob.settings.durationSeconds, ms: Math.round(performance.now() - activeJob.started) });
      queue = [];
      finishAll();
      break;
    case "error":
      if (activeJob.settings.model === "flash") {
        // Flash didn't work on this computer: make the same song with the standard AI instead
        const job = activeJob;
        track("flash_fallback", { seconds: job.settings.durationSeconds, message: message.message.slice(0, 200), ms: Math.round(performance.now() - job.started) });
        localStorage.setItem("songgen:model", "standard");
        const standard = modelOptions.querySelector<HTMLInputElement>('input[value="standard"]');
        if (standard) standard.checked = true;
        const toStandard = (j: Omit<Job, "started">) => ({ ...j, settings: { ...j.settings, model: "standard" as ModelId } });
        queue = [toStandard({ id: crypto.randomUUID(), settings: job.settings, seed: job.seed, versionLabel: job.versionLabel }), ...queue.map(toStandard)];
        activeJob = undefined;
        flashWorker?.terminate();
        flashWorker = undefined;
        runNext();
        break;
      }
      track("fail", {
        seconds: activeJob.settings.durationSeconds,
        model: activeJob.settings.model,
        message: message.message.slice(0, 200),
        ms: Math.round(performance.now() - activeJob.started),
      });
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
  void keepAwake(false);
  endTrail();
  setBusy(false);
  if (PHONE) {
    // A phone closes the whole engine after every song: nothing left running, nothing left in memory
    window.setTimeout(() => {
      if (activeJob) return;
      worker?.terminate();
      worker = undefined;
      warmed = false;
    }, 1500);
  }
  void pumpWords();
  updateFirstRunNote();
  void updateStorage();
  scheduleRelease();
}

// ---------- test tool ----------

// For measuring how well songs match the "Sound" text (see lab.worker.ts).
// Nothing on the page uses it; it loads only when called from the console.
let labWorker: Worker | undefined;
let labCalls = 0;
let labQuiet = false; // during a test run, songs are not listened to for their words
(window as unknown as { __lab: unknown }).__lab = {
  quiet(on: boolean) {
    labQuiet = on;
  },
  describe: describeSound,
  async score(songId: string, labels: string[]) {
    const song = (await listSongs()).find((saved) => saved.id === songId);
    if (!song) throw new Error("No such song");
    const pcm = new Int16Array((await song.wav.arrayBuffer()).slice(44));
    const mono = new Float32Array(pcm.length / 2);
    for (let i = 0; i < mono.length; i++) mono[i] = (pcm[2 * i]! + pcm[2 * i + 1]!) / 65536;
    labWorker ??= new Worker(new URL("./lab.worker.ts", import.meta.url), { type: "module" });
    const id = ++labCalls;
    const lab = labWorker;
    return new Promise((resolve, reject) => {
      const onMessage = (event: MessageEvent<{ id: number; scores?: number[]; error?: string }>) => {
        if (event.data.id !== id) return;
        lab.removeEventListener("message", onMessage);
        if (event.data.error) reject(new Error(event.data.error));
        else resolve(event.data.scores);
      };
      lab.addEventListener("message", onMessage);
      lab.postMessage({ id, audio: mono, labels }, [mono.buffer]);
    });
  },
};

// ---------- phones ----------

// A phone's browser tab gets little memory, so there the AI is never kept
// loaded (see the "phone" memory tier) and the heavy extras are left out:
// Strict, lighting up the words, the longest songs and the warm-up.

// The screen going dark pauses the page and can lose the song being made
let wakeLock: WakeLockSentinel | undefined;
async function keepAwake(on: boolean) {
  try {
    if (on && !wakeLock && document.visibilityState === "visible") {
      wakeLock = await navigator.wakeLock?.request("screen");
      wakeLock?.addEventListener("release", () => (wakeLock = undefined));
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = undefined;
    }
  } catch {
    /* not allowed right now (low battery, background): carry on without */
  }
}
document.addEventListener("visibilitychange", () => {
  if (activeJob) void keepAwake(true);
});

// A trail of where a song got to. A phone that runs out of memory closes the
// page without a word, so the trail left behind is the only way to know.
const TRAIL_KEY = "songgen:trail";
let trailStage = "";
function trail(stage: string) {
  if (stage === trailStage) return;
  trailStage = stage;
  const crumb = { stage, at: Date.now(), tier: memoryTier(), mb: Math.round(downloadedBytes / 1e6), secs: activeJob?.settings.durationSeconds };
  try {
    localStorage.setItem(TRAIL_KEY, JSON.stringify(crumb));
  } catch {
    /* storage full or blocked */
  }
  if (PHONE) track("crumb", { stage, mb: crumb.mb, t: activeJob ? Math.round((performance.now() - activeJob.started) / 1000) : 0 });
}
function endTrail() {
  trailStage = "";
  localStorage.removeItem(TRAIL_KEY);
}
// Leaving on purpose is not a crash
window.addEventListener("pagehide", () => {
  if (!activeJob) return;
  try {
    const crumb = JSON.parse(localStorage.getItem(TRAIL_KEY) ?? "null") as Record<string, unknown> | null;
    if (crumb) localStorage.setItem(TRAIL_KEY, JSON.stringify({ ...crumb, left: true }));
  } catch {
    /* nothing to mark */
  }
});
/** On opening the page: was a song cut short by the page being closed under it? */
function reportLastCrash() {
  let crumb: { stage?: string; at?: number; tier?: string; mb?: number; secs?: number; left?: boolean } | null = null;
  try {
    crumb = JSON.parse(localStorage.getItem(TRAIL_KEY) ?? "null");
  } catch {
    /* unreadable: treat as none */
  }
  localStorage.removeItem(TRAIL_KEY);
  if (!crumb || crumb.left || !crumb.stage || Date.now() - (crumb.at ?? 0) > 86_400_000) return;
  const crashes = Number(localStorage.getItem("songgen:crashes") ?? "0") + 1;
  localStorage.setItem("songgen:crashes", String(crashes));
  track("crash", { stage: crumb.stage, tier: crumb.tier, mb: crumb.mb, seconds: crumb.secs, n: crashes, phone: PHONE });
  if (!PHONE) return;
  showError(
    crashes >= 2
      ? "This phone ran out of memory again while making the song. It may not have enough memory for this yet. It works on a computer."
      : "Your phone ran out of memory while making the song. Close other apps and tabs, then try again. What was downloaded is kept.",
    `Stopped at "${crumb.stage}" after ${crumb.mb ?? 0} MB downloaded.`,
  );
}

// ---------- graphics memory ----------

// The fast engine path: checked against the original engine on real hardware
// (same song to within rounding). If it ever fails its own check on some
// graphics driver, the worker falls back to the original engine and this
// browser remembers that for a week, or until the engine changes.
const FAST_ENGINE = true;
const ENGINE_VERSION = 1;
const ENGINE_KEY = "songgen:engine";
function referenceEngineRemembered(): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem(ENGINE_KEY) ?? "null") as { version: number; at: number } | null;
    return saved !== null && saved.version === ENGINE_VERSION && Date.now() - saved.at < 7 * 86_400_000;
  } catch {
    return false;
  }
}
function rememberReferenceEngine(reason: string) {
  console.warn("Using the original engine on this device:", reason);
  try {
    localStorage.setItem(ENGINE_KEY, JSON.stringify({ version: ENGINE_VERSION, at: Date.now(), reason }));
  } catch {
    /* storage blocked */
  }
}

let testing = false;

/** Engine settings for this computer. `songgen:tuning` in localStorage overrides them when testing. */
function tuning(): Tuning {
  let override: Partial<Tuning> = {};
  try {
    // sessionStorage first: a test in one tab should not change the others
    override = JSON.parse(
      sessionStorage.getItem("songgen:tuning") ?? localStorage.getItem("songgen:tuning") ?? "{}",
    ) as Partial<Tuning>;
  } catch {
    /* ignore a malformed override */
  }
  testing = Object.keys(override).length > 0; // a test run must not change what this browser remembers
  return {
    tier: override.tier ?? memoryTier(),
    // With plenty of ordinary memory, model parts that don't fit on the graphics card wait there
    hostBytes: override.hostBytes ?? (!PHONE && ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 0) >= 16 ? 3e9 : 0),
    reference: override.reference ?? (!FAST_ENGINE || referenceEngineRemembered()),
    fastOff: override.fastOff,
    guidance: override.guidance,
    rawSound: override.rawSound,
    shift: override.shift,
    steps: override.steps,
    simulate: override.simulate,
    flash: override.flash,
  };
}

// The AI stays loaded between songs so the next one starts at once. It is let
// go after a while, sooner when the tab is in the background, so an idle tab
// never holds graphics memory that a game or another app could use.
const RELEASE_IDLE_MS = 10 * 60_000;
const RELEASE_HIDDEN_MS = 2 * 60_000;
let releaseTimer = 0;
let warmed = false;
const lightDevice = () => PHONE || memoryTier() === "low" || memoryTier() === "mid";
function scheduleRelease() {
  window.clearTimeout(releaseTimer);
  if ((!worker && !flashWorker) || activeJob) return;
  releaseTimer = window.setTimeout(
    () => {
      if (activeJob) return;
      worker?.postMessage({ type: "release" } satisfies ToWorker);
      flashWorker?.postMessage({ type: "release" } satisfies ToWorker);
      warmed = false; // the next visit to the form warms it again
    },
    // Devices whose graphics memory is the computer's own memory (laptops, Macs) give it back quickly
    lightDevice() ? (document.hidden ? 10_000 : 60_000) : document.hidden ? RELEASE_HIDDEN_MS : RELEASE_IDLE_MS,
  );
}
document.addEventListener("visibilitychange", scheduleRelease);

// A head start: once someone starts filling the form in, load the AI onto the
// graphics card so their song starts composing the moment they ask. Only when
// the AI is already saved on this computer; it never triggers a download.
function warmUp() {
  if (warmed || activeJob || !gpuSupported || PHONE) return;
  const model = selectedModel();
  if (!setupDone[model]) return;
  warmed = true;
  if (model === "flash") {
    sendTo("flash", { type: "warm", model, tuning: tuning() });
    scheduleRelease();
    return;
  }
  send({ type: "warm", model, tuning: tuning() });
  scheduleRelease();
}
form.addEventListener("focusin", warmUp);
form.addEventListener("pointerdown", warmUp);

$<HTMLButtonElement>("cancel").addEventListener("click", () => {
  if (!activeJob) return;
  stageEl.textContent = "Stopping…";
  sendTo(activeJob.settings.model, { type: "cancel" });
});

function setBusy(busy: boolean) {
  makeBtn.disabled = busy;
  makeBtn.textContent = busy ? "Making your song…" : "Make my song";
  progressEl.hidden = !busy;
  // The terms line steps aside while a song is being made
  document.querySelector<HTMLElement>(".fine-print")?.toggleAttribute("hidden", busy);
  window.clearInterval(timer);
  if (busy) {
    timer = window.setInterval(renderTime, 1000);
    renderTime();
  }
}

// The meter moves 1:1 with real work: each stage reports its own units
// (layers of each composing step, slices of audio while rendering), and
// between reports it creeps forward at the pace the previous units took.
type Stages = Record<string, { label: string; from: number; to: number }>;
const STAGES: Stages = {
  starting: { label: "Getting ready", from: 0, to: 0.02 },
  conditioning: { label: "Reading your lyrics and sound", from: 0.02, to: 0.28 },
  sampling: { label: "Composing", from: 0.28, to: 0.62 },
  vae: { label: "Rendering the audio", from: 0.62, to: 1 },
};
// With "Stick to my lyrics" on, planning comes first and takes most of the time
const PLAN_STAGES: Stages = {
  starting: { label: "Getting ready", from: 0, to: 0.02 },
  "lm.load": { label: "Getting ready for your lyrics", from: 0.02, to: 0.06 },
  "lm.cot": { label: "Reading your lyrics", from: 0.06, to: 0.24 },
  "lm.codes": { label: "Planning where each line goes", from: 0.24, to: 0.76 },
  conditioning: { label: "Reading your lyrics and sound", from: 0.76, to: 0.81 },
  sampling: { label: "Composing", from: 0.81, to: 0.93 },
  vae: { label: "Rendering the audio", from: 0.93, to: 1 },
};
// Flash plans every song itself, then composes, then renders
const FLASH_STAGES: Stages = {
  starting: { label: "Getting ready", from: 0, to: 0.02 },
  "lm.load": { label: "Getting ready for your lyrics", from: 0.02, to: 0.05 },
  "lm.cot": { label: "Reading your lyrics", from: 0.05, to: 0.12 },
  "lm.codes": { label: "Planning where each line goes", from: 0.12, to: 0.5 },
  conditioning: { label: "Reading your lyrics and sound", from: 0.5, to: 0.54 },
  "flash.dit": { label: "Composing", from: 0.54, to: 0.86 },
  vae: { label: "Rendering the audio", from: 0.86, to: 1 },
};
const stages = (): Stages => (activeJob?.settings.model === "flash" ? FLASH_STAGES : activeJob?.settings.plan ? PLAN_STAGES : STAGES);
// The helper's first pass has no set length; it usually ends within this many words
const READING_UNITS = 150;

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
  trail(stage);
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
    const sampling = stages().sampling!;
    stageEl.textContent = `${prefix}${sampling.label} (step ${stepNo} of ${steps})`;
    report("sampling", sampling.from, sampling.to, (stepNo - 1) * layers + completed, steps * layers);
    return;
  }
  if (stage === "downloads.done") {
    if (!setupFinished && downloadedBytes > 5e6 && activeJob) {
      const sec = (performance.now() - setupStartedAt) / 1000;
      track("setup_done", {
        model: activeJob.settings.model,
        mb: Math.round(downloadedBytes / 1e6),
        sec: Math.round(sec),
        mbps: Math.round((downloadedBytes / 1e6 / Math.max(1, sec)) * 10) / 10,
      });
    }
    setupFinished = true;
    setupEl.hidden = true;
    return;
  }
  const known = stages()[stage];
  if (!known) return; // internal stage names never reach the page
  stageEl.textContent = `${prefix}${known.label}`;
  if (stage === "lm.cot") report(stage, known.from, known.to, Math.min(completed, READING_UNITS), READING_UNITS);
  else report(stage, known.from, known.to, completed, Math.max(1, total));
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
  // What is left to fetch: the lyrics helper alone, or the whole first-time setup
  const approx = setupOnlyPlanner ? PART_BYTES.planner + PLANNER_EXTRA_BYTES : setupBytes;
  const before = setupOnlyPlanner ? Math.min(PART_BYTES.planner, saved.planner) : savedBefore;
  const have = Math.min(approx, before + downloadedBytes);
  // The sizes are estimates, so the bar can sit at 99% while the last bytes
  // arrive: 3 seconds after reaching 99% (or when nothing more comes), it's done
  const now = performance.now();
  if (have >= approx * 0.99 && !reached99At) reached99At = now;
  if ((reached99At && now - reached99At > 3000) || (have >= approx * 0.97 && now - lastByteAt > 3000)) {
    setupFinished = true;
    setupEl.hidden = true;
    return;
  }
  const percent = Math.min(99, Math.floor((have / approx) * 100));
  setupEl.hidden = false;
  setupFill.style.width = `${percent}%`;
  const what = "One-time download";
  downloadEl.textContent = `${what}: ${percent}% (${formatGb(have)} of about ${formatGb(approx)}). Keep this tab open.`;
}

function renderTime() {
  if (!activeJob) return;
  if (!setupEl.hidden) renderDownload(); // lets a finished download's bar go away
  const seconds = Math.round((performance.now() - activeJob.started) / 1000);
  timeEl.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function showError(text: string, details = "") {
  errorEl.textContent = text;
  errorEl.hidden = false;
  errorDetailsText.textContent = details.trim();
  errorDetailsEl.hidden = details.trim() === "";
  errorDetailsEl.open = false;
}
function hideError() {
  errorEl.hidden = true;
  errorDetailsEl.hidden = true;
}

window.addEventListener("beforeunload", (event) => {
  if (activeJob) event.preventDefault();
});

// ---------- song list ----------

interface SongNode {
  title: HTMLSpanElement;
  setNumber(n: number | undefined): void;
  li: HTMLLIElement;
  audio: HTMLAudioElement;
  urls: string[];
  words?: WordsBlock | undefined;
}
const songNodes = new Map<string, SongNode>();

function slug(text: string) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "song";
}
function clock(seconds: number) {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// ---------- words lit up as they're sung ----------

// A listening model (Whisper) hears each finished song and notes when every
// word is sung. It is a one-time extra download, so the first time it waits
// for the person to ask; after that every new song is listened to by itself.
const WORDS_KEY = "songgen:wordsReady"; // set once the word follower is saved
const WORDS_CACHE = "transformers-cache";
// 2: the voice is separated first, and the full mix is tried when that hears too little
// 3: listens again where the model lost its place and stamped words with junk times
const WORDS_VERSION = 4;

// Part of the one-time download: every song with words gets them lit up
const wordsEnabled = true;
let wordsWorker: Worker | undefined;
let wordsBusy = false;
let wordsLoading: { loaded: number; total: number } | undefined;
const wordsQueue: SavedSong[] = [];
const wordsWaiting = new Map<string, { resolve: (result: { words: HeardWord[]; voiced: Voiced }) => void; reject: (error: Error) => void }>();

const sungLyrics = (song: SavedSong) => !song.settings.instrumental && song.settings.lyrics.trim() !== "";

async function wordsCacheBytes(): Promise<number> {
  try {
    if (!(await caches.has(WORDS_CACHE))) return 0;
    const cache = await caches.open(WORDS_CACHE);
    let total = 0;
    for (const request of await cache.keys()) total += Number((await cache.match(request))?.headers.get("content-length") ?? 0);
    return total;
  } catch {
    return 0;
  }
}

function getWordsWorker(): Worker {
  if (!wordsWorker) {
    wordsWorker = new Worker(new URL("./words.worker.ts", import.meta.url), { type: "module" });
    wordsWorker.onmessage = (event: MessageEvent<WordsReply>) => {
      const message = event.data;
      if (message.type === "progress") {
        wordsLoading = { loaded: message.loaded, total: message.total };
        for (const node of songNodes.values()) node.words?.refresh();
      } else if (message.type === "words") {
        wordsWaiting.get(message.id)?.resolve({ words: message.words, voiced: message.voiced });
        wordsWaiting.delete(message.id);
      } else if (message.type === "error" && message.id) {
        wordsWaiting.get(message.id)?.reject(new Error(message.message));
        wordsWaiting.delete(message.id);
      }
    };
  }
  return wordsWorker;
}

/** The song as 44.1 kHz stereo, what the voice separation takes. */
async function songStereo(wav: Blob): Promise<[Float32Array, Float32Array]> {
  const decoder = new OfflineAudioContext(2, 1, 44100);
  const buffer = await decoder.decodeAudioData(await wav.arrayBuffer());
  const left = new Float32Array(buffer.getChannelData(0));
  const right = buffer.numberOfChannels > 1 ? new Float32Array(buffer.getChannelData(1)) : new Float32Array(left);
  return [left, right];
}

function queueWords(song: SavedSong) {
  // Songs followed before the voice was separated get followed again, properly
  if (PHONE || !wordsEnabled || song.wordsVersion === WORDS_VERSION || !sungLyrics(song) || wordsQueue.some((s) => s.id === song.id)) return;
  wordsQueue.push(song);
  void pumpWords();
}

// The follower holds about a gigabyte while loaded, so it is closed once it has nothing left to do
let wordsCloseTimer = 0;
function closeWordsWhenIdle() {
  window.clearTimeout(wordsCloseTimer);
  wordsCloseTimer = window.setTimeout(() => {
    if (wordsBusy || wordsQueue.length) return;
    wordsWorker?.terminate();
    wordsWorker = undefined;
  }, lightDevice() ? 5_000 : 60_000);
}

/** Listens to one song at a time, and never while a song is being made. */
async function pumpWords() {
  if (wordsBusy || activeJob || !wordsEnabled || labQuiet) return;
  const song = wordsQueue.shift();
  if (!song) return;
  wordsBusy = true;
  songNodes.get(song.id)?.words?.refresh();
  try {
    const [left, right] = await songStereo(song.wav);
    const { words, voiced } = await new Promise<{ words: HeardWord[]; voiced: Voiced }>((resolve, reject) => {
      wordsWaiting.set(song.id, { resolve, reject });
      const request: WordsRequest = { type: "listen", id: song.id, left, right, language: song.settings.language || "en", lyrics: song.settings.lyrics };
      getWordsWorker().postMessage(request, [left.buffer, right.buffer]);
    });
    wordsLoading = undefined;
    localStorage.setItem(WORDS_KEY, "1");
    updateFirstRunNote();
    const done = { ...song, heard: words, voiced, wordsVersion: WORDS_VERSION };
    await attachHeard(song.id, words, voiced, WORDS_VERSION);
    songNodes.get(song.id)?.words?.setSong(done);
    track("words", { seconds: Math.round(song.durationSeconds), heard: words.length });
  } catch (error) {
    console.warn("Could not follow the words", error);
    songNodes.get(song.id)?.words?.fail();
  } finally {
    wordsBusy = false;
    void updateStorage();
    void pumpWords();
    closeWordsWhenIdle();
  }
}

// Songs made before a reload, or before the helper was ready, get their turn too
window.setTimeout(() => void listSongs().then((songs) => songs.forEach(queueWords)), 4000);


interface WordsBlock {
  el: HTMLElement;
  setSong(song: SavedSong): void;
  refresh(): void;
  fail(): void;
}

function wordsBlock(initial: SavedSong, audio: HTMLAudioElement, meta: HTMLElement): WordsBlock {
  let song = initial;
  let failed = false;
  const el = document.createElement("div");
  el.className = "song-words";
  // A small, quiet lyrics icon at the right end of the lyrics line: opens the
  // full lyrics, and lights up while they're open
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "words-toggle";
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-label", "Show lyrics");
  toggle.innerHTML =
    '<svg class="wt-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h11M4 11h8M4 16h6"/><path d="M17 17.5V9l4-1"/><circle cx="15.5" cy="17.5" r="1.8"/></svg>';
  const panel = document.createElement("div");
  panel.className = "words-panel";
  const panelInner = document.createElement("div");
  panelInner.className = "words-panel-inner";
  panel.append(panelInner);
  let panelOpen = false;
  toggle.addEventListener("click", () => {
    panelOpen = !panelOpen;
    el.closest(".song")?.classList.toggle("lyrics-open", panelOpen);
    toggle.setAttribute("aria-expanded", String(panelOpen));
    toggle.setAttribute("aria-label", panelOpen ? "Hide lyrics" : "Show lyrics");
    if (panelOpen) {
      currentLine = undefined;
      paint();
    }
  });
  const sheet = document.createElement("div");
  sheet.className = "words-sheet";
  const status = document.createElement("p");
  status.className = "words-status small";
  panelInner.append(sheet, status);
  el.append(panel);

  // While the song plays, the line under the title becomes a strip of the
  // lyrics that slides along, the word being sung kept in the middle
  const ticker = document.createElement("div");
  ticker.className = "ticker";
  ticker.setAttribute("aria-hidden", "true");
  const track = document.createElement("div");
  track.className = "ticker-track";
  ticker.append(track);
  // The description and the lyrics share one line: when singing starts, the
  // description slides off to the left and the lyrics come in from the right
  const subline = document.createElement("div");
  subline.className = "subline";
  meta.before(subline);
  // In an instrumental break mid-song, little notes hop until the singing returns
  const notes = document.createElement("div");
  notes.className = "break-notes";
  notes.setAttribute("aria-hidden", "true");
  notes.innerHTML = "<span>♪</span><span>♫</span><span>♪</span><span>♫</span><span>♪</span>";
  subline.append(meta, ticker, notes);
  // The arrow sits at the right end of that line; opened, it moves to the middle
  subline.after(toggle);
  let measuredWidth = -1;
  let lyricStretches: Voiced = [];
  let shownPos = NaN;
  let lastFrame = 0;

  let timed: { span: HTMLSpanElement; tick: HTMLSpanElement; line: HTMLElement; lineTicks: HTMLSpanElement[]; s: number; e: number; heard: boolean }[] = [];
  let current = -1;
  let currentLine: HTMLElement | undefined;

  const render = () => {
    sheet.replaceChildren();
    track.replaceChildren();
    measuredWidth = -1;
    timed = [];
    current = -1;
    currentLine = undefined;
    const lines = alignWords(song.settings.lyrics, song.heard ?? [], song.durationSeconds, song.voiced);
    lyricStretches = lyricParts(song.settings.lyrics, song.heard ?? [], song.durationSeconds, song.voiced);
    const anyTimed = lines.some((line) => line.words.some((w) => w.s !== undefined));
    for (const line of lines) {
      if (line.tag !== undefined) {
        const tag = document.createElement("p");
        tag.className = "words-tag";
        tag.textContent = line.tag;
        sheet.append(tag);
        continue;
      }
      const p = document.createElement("p");
      p.className = "words-line";
      const lineTicks: HTMLSpanElement[] = [];
      if (track.childElementCount > 0) {
        const sep = document.createElement("span");
        sep.className = "tsep";
        sep.textContent = "/";
        track.append(sep);
      }
      line.words.forEach((word, i) => {
        const span = document.createElement("span");
        span.className = "word";
        span.textContent = word.text;
        const tick = document.createElement("span");
        tick.className = "tword";
        tick.textContent = word.text;
        tick.style.setProperty("--d", `${Math.min(i, 10) * 40}ms`);
        track.append(tick);
        lineTicks.push(tick);
        // Every word with a time keeps the lyrics moving; only words actually
        // heard light up, the ones we couldn't hear stay grey
        if (word.s !== undefined && word.e !== undefined) {
          const s = word.s;
          // Strict songs follow the lyrics closely, so every word counts as sung
          const heard = word.heard === true || song.settings.plan === true;
          timed.push({ span, tick, line: p, lineTicks, s, e: word.e, heard });
          if (!heard) {
            span.classList.add("missed");
            tick.classList.add("missed");
            span.title = "We couldn't hear this word in the song";
          }
          span.addEventListener("click", () => {
            audio.currentTime = s;
            paint();
          });
        } else if (anyTimed && !song.settings.plan) {
          tick.classList.add("missed");
          span.classList.add("missed");
          span.title = "We couldn't hear this word in the song";
        }
        p.append(span);
        if (i < line.words.length - 1) p.append(" ");
      });
      sheet.append(p);
    }
    timed.sort((a, b) => a.s - b.s);
    el.classList.toggle("is-timed", anyTimed);
    refresh();
    paint();
  };

  const refresh = () => {
    status.replaceChildren();
    if (song.heard) {
      if (!el.classList.contains("is-timed")) status.textContent = "We couldn't match the lyrics to this song.";
      return;
    }
    if (failed) {
      status.textContent = "We couldn't match the lyrics to this song.";
      return;
    }
    const queued = wordsQueue.some((s) => s.id === song.id);
    if (wordsLoading && wordsLoading.total > 0 && wordsLoading.loaded < wordsLoading.total) {
      status.textContent = `Getting ready to process lyrics: ${Math.floor((wordsLoading.loaded / wordsLoading.total) * 100)}%`;
    } else status.textContent = queued ? "Waiting to process lyrics…" : "Processing lyrics…";
  };

  // Light the word being sung, dim the ones already sung, keep the line in view
  const paint = () => {
    if (timed.length === 0) return;
    const t = audio.currentTime;
    let lo = 0, hi = timed.length - 1, found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (timed[mid]!.s <= t) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (found !== current) {
      const from = Math.min(found, current), to = Math.max(found, current);
      for (let i = Math.max(0, from); i <= to; i++) {
        const lit = i < found && timed[i]!.heard;
        timed[i]!.span.classList.toggle("done", lit);
        timed[i]!.tick.classList.toggle("done", lit);
      }
      if (current >= 0) {
        timed[current]!.span.classList.remove("now");
        timed[current]!.tick.classList.remove("now");
      }
      current = found;
    }
    const word = timed[current];
    const singing = word !== undefined && t < word.e + 0.35;
    if (word) {
      word.span.classList.toggle("now", singing && word.heard);
      word.tick.classList.toggle("now", singing && word.heard);
    }
    slide(t);
    const line = word?.line;
    if (line !== currentLine) {
      currentLine?.classList.remove("active");
      line?.classList.add("active");
      currentLine = line;
      if (line && panelOpen) sheet.scrollTo({ top: line.offsetTop - sheet.clientHeight / 2 + line.offsetHeight / 2, behavior: "smooth" });
    }
  };
  // Where the strip should sit for a word: its whole line in the middle, so
  // the strip stays still while the line is sung. A line wider than the strip
  // follows the word, but only as far as it has to.
  const targetFor = (w: (typeof timed)[number], width: number) => {
    const first = w.lineTicks[0]!, last = w.lineTicks[w.lineTicks.length - 1]!;
    const start = first.offsetLeft, end = last.offsetLeft + last.offsetWidth;
    if (end - start <= width * 0.86) return (start + end) / 2;
    const word = w.tick.offsetLeft + w.tick.offsetWidth / 2;
    return Math.min(end - width * 0.43, Math.max(start + width * 0.43, word));
  };
  const slide = (t: number) => {
    const k = current;
    const a = k >= 0 ? timed[k] : undefined;
    const b = timed[k + 1];
    // Only while someone is singing: from half a second before a line until 2 s after it,
    // so short gaps between lines don't flicker to the notes
    // The description shows only while the song is paused or stopped
    const started = !audio.paused;
    const parts = lyricStretches;
    const singing =
      parts && parts.length > 0
        ? parts.some(([s, e]) => t >= s - 0.5 && t <= e + 2)
        : (a !== undefined && t < a.e + 2) || (b !== undefined && b.s - t < 0.5);
    // With the full lyrics open below, the line under the title shows the notes instead
    const show = timed.length > 0 && started && singing && !panelOpen;
    if (subline.classList.contains("lyrics-on") !== show) shownPos = NaN; // arrive in place
    subline.classList.toggle("lyrics-on", show);
    // Playing with no line to show (a break, or the full lyrics open below): the notes hop
    subline.classList.toggle("break-on", timed.length > 0 && started && (!singing || panelOpen));
    if (!show) return;
    const width = ticker.clientWidth;
    if (width !== measuredWidth) {
      measuredWidth = width;
      shownPos = NaN;
    }
    // The line being sung, or the next one once it is a second away
    const focus = b && b.s - t < 0.5 && (!a || a.lineTicks !== b.lineTicks) && (!a || t > a.e) ? b : (a ?? b);
    if (!focus) return;
    const target = targetFor(focus, width);
    // Ease towards it at a steady, gentle pace
    const now = performance.now();
    const dt = Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    shownPos = Number.isNaN(shownPos) || audio.paused ? target : shownPos + (target - shownPos) * (1 - Math.exp(-dt / 0.22));
    track.style.transform = `translateX(${Math.round((width / 2 - shownPos) * 10) / 10}px)`;
  };
  let frame = 0;
  const loop = () => {
    paint();
    frame = audio.paused ? 0 : requestAnimationFrame(loop);
  };
  audio.addEventListener("play", () => {
    if (!frame) frame = requestAnimationFrame(loop);
    // An older song gets listened to the first time it is played
    queueWords(song);
  });
  audio.addEventListener("seeked", paint);
  audio.addEventListener("pause", paint);
  audio.addEventListener("ended", () => requestAnimationFrame(paint));
  audio.addEventListener("timeupdate", () => {
    if (audio.paused) paint();
  });

  render();
  return {
    el,
    setSong(next) {
      song = next;
      render();
    },
    refresh,
    fail() {
      failed = true;
      refresh();
    },
  };
}

// ---------- MP3s, made in the background ----------

let mp3Worker: Worker | undefined;
const mp3Jobs = new Map<string, Promise<Blob>>();
const mp3Waiting = new Map<string, { resolve: (mp3: Blob) => void; reject: (error: Error) => void }>();
const mp3Ready = new Map<string, Blob>();

/** The song's MP3, encoding it first if that hasn't happened yet. */
function makeMp3(song: SavedSong): Promise<Blob> {
  const ready = song.mp3 ?? mp3Ready.get(song.id);
  if (ready) return Promise.resolve(ready);
  let job = mp3Jobs.get(song.id);
  if (!job) {
    if (!mp3Worker) {
      mp3Worker = new Worker(new URL("./mp3.worker.ts", import.meta.url), { type: "module" });
      mp3Worker.onmessage = (event: MessageEvent<Mp3Reply>) => {
        const reply = event.data;
        const waiting = mp3Waiting.get(reply.id);
        mp3Waiting.delete(reply.id);
        if ("mp3" in reply) waiting?.resolve(reply.mp3);
        else waiting?.reject(new Error(reply.error));
      };
    }
    job = new Promise<Blob>((resolve, reject) => {
      mp3Waiting.set(song.id, { resolve, reject });
      mp3Worker!.postMessage({ id: song.id, wav: song.wav } satisfies Mp3Request);
    });
    mp3Jobs.set(song.id, job);
    job.then(
      (mp3) => {
        mp3Ready.set(song.id, mp3);
        void attachMp3(song.id, mp3);
      },
      (error: unknown) => {
        mp3Jobs.delete(song.id);
        console.warn("MP3 encoding failed", error);
      },
    );
  }
  return job;
}

function saveFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function buildSong(song: SavedSong): SongNode {
  const li = document.createElement("li");

  const info = document.createElement("div");
  const title = document.createElement("h3");
  // The name, and a grey "#2" when other songs share it
  const titleText = document.createElement("span");
  titleText.className = "title-text";
  titleText.textContent = song.title;
  const titleNum = document.createElement("span");
  titleNum.className = "title-num";
  title.append(titleText, titleNum);
  title.title = "Double-click to rename";
  title.addEventListener("dblclick", () => startRename(song.id, titleText));
  // Phones don't send double-clicks: two taps close together rename too
  let lastTap = 0;
  title.addEventListener("pointerup", (event) => {
    if (event.pointerType !== "touch") return;
    if (event.timeStamp - lastTap < 350) {
      event.preventDefault();
      startRename(song.id, titleText);
      lastTap = 0;
    } else lastTap = event.timeStamp;
  });
  const meta = document.createElement("p");
  meta.className = "meta";
  const style = song.settings.style.trim() || (song.settings.instrumental ? "Instrumental" : "Pop");
  meta.textContent = style.length > 70 ? `${style.slice(0, 69)}…` : style;
  info.append(title, meta);
  // Barely there in the corner: the seed, to make this exact song again
  const seed = document.createElement("span");
  seed.className = "song-seed";
  seed.textContent = `Seed ${song.seed}`;
  seed.title = "Click to copy. Put it in More options, Seed, to make this song again.";
  seed.addEventListener("click", () => {
    void navigator.clipboard?.writeText(String(song.seed)).then(() => {
      seed.textContent = "Copied";
      window.setTimeout(() => (seed.textContent = `Seed ${song.seed}`), 1200);
    });
  });

  const wavUrl = URL.createObjectURL(song.wav);
  const { wrap: player, audio } = createPlayer(wavUrl, song.durationSeconds, song.title);

  const actions = document.createElement("div");
  actions.className = "actions";
  const fileBase = () => `${slug(titleText.textContent || song.title)}-${song.seed}`;
  const mp3Button = iconButton(fileIcon("MP3"), "", "Download MP3", () => {
    if (mp3Button.disabled) return;
    mp3Button.disabled = true;
    makeMp3(song)
      .then((mp3) => {
        saveFile(mp3, `${fileBase()}.mp3`);
        track("download", { format: "mp3", seconds: song.durationSeconds });
      })
      .catch(() => showError("The MP3 couldn't be made. The WAV download still works."))
      .finally(() => {
        mp3Button.disabled = false;
      });
  });
  const wavButton = iconButton(fileIcon("WAV"), "", "Download WAV (best quality)", () => {
    saveFile(song.wav, `${fileBase()}.wav`);
    track("download", { format: "wav", seconds: song.durationSeconds });
  });
  const shareButton = iconButton(SHARE_ICON, "", "Share", () => {
    if (shareButton.disabled) return;
    shareButton.disabled = true;
    void shareSong(song, `${fileBase()}.mp3`).finally(() => {
      shareButton.disabled = false;
    });
  });
  const againButton = iconButton(AGAIN_ICON, "", "Make another version", () =>
    startJobs([{ id: crypto.randomUUID(), settings: song.settings, seed: randomSeed(), versionLabel: "" }], "again"),
  );
  const editButton = iconButton(EDIT_ICON, "", "Edit and make again", () => {
    // Put this song's words and sound back in the form to change them
    const st = song.settings;
    lyricsEl.value = st.instrumental ? "" : st.lyrics;
    styleEl.value = st.style;
    bpmEl.value = st.bpm ? String(st.bpm) : "";
    keyEl.value = st.keyscale ?? "";
    planEl.checked = st.plan === true && !st.instrumental;
    autoInstrumental();
    syncChips();
    track("edit");
    form.scrollIntoView({ behavior: "smooth", block: "start" });
    lyricsEl.focus({ preventScroll: true });
  });
  const deleteButton = iconButton(TRASH_ICON, "", "Delete", () => void deleteSong(song.id).then(() => renderSongs()));
  deleteButton.classList.add("delete");
  againButton.classList.add("push-right");
  actions.append(mp3Button, wavButton, shareButton, againButton, editButton, deleteButton);

  info.className = "song-info";
  const body = document.createElement("div");
  body.className = "song-body";
  body.append(info, player);
  const words = sungLyrics(song) ? wordsBlock(song, audio, meta) : undefined;
  if (words) body.insertBefore(words.el, player);
  // Top-right corner, in line with the time: the lyrics button
  const corner = document.createElement("span");
  corner.className = "song-corner";
  const lyricsBtn = body.querySelector<HTMLButtonElement>(".words-toggle");
  if (lyricsBtn) corner.append(lyricsBtn);
  // The middle of the button row: the seed, then the ACE Music credit for Flash songs
  const mid = document.createElement("span");
  mid.className = "song-mid";
  mid.append(seed);
  if (song.settings.model === "flash") {
    // Required by the Flash licence, kept as quiet as the seed
    const credit = document.createElement("a");
    credit.className = "song-credit";
    credit.href = "https://acemusic.ai";
    credit.target = "_blank";
    credit.rel = "noopener";
    credit.textContent = "Powered by ACE Music";
    mid.append(credit);
  }
  actions.insertBefore(mid, againButton);
  if (lyricsBtn) li.append(corner);
  li.append(body, actions);
  {
    // When it was made: the time within the last day, the date after that
    const time = document.createElement("span");
    time.className = "song-time";
    const made = new Date(song.createdAt);
    const recent = Date.now() - song.createdAt < 86_400_000;
    time.textContent = recent
      ? made.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : made.toLocaleDateString([], { day: "numeric", month: "short", ...(made.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });
    time.title = made.toLocaleString();
    li.prepend(time);
  }
  return {
    li,
    audio,
    urls: [wavUrl],
    words,
    title: titleText,
    setNumber(n) {
      titleNum.textContent = n ? ` #${n}` : "";
    },
  };
}

/** Edit a song's name in place: Enter or clicking away saves, Escape cancels. */
function startRename(id: string, el: HTMLElement) {
  if (el.isContentEditable) return;
  const before = el.textContent ?? "";
  el.contentEditable = "plaintext-only";
  el.classList.add("renaming");
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  const selection = getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  const finish = (save: boolean) => {
    el.removeEventListener("keydown", onKey);
    el.removeEventListener("blur", onBlur);
    el.contentEditable = "false";
    el.classList.remove("renaming");
    const next = (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!save || next === "" || next === before) {
      el.textContent = before;
      return;
    }
    el.textContent = next;
    track("rename");
    void renameSong(id, next).then(() => renderSongs());
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Enter") {
      event.preventDefault();
      finish(true);
      el.blur();
    } else if (event.key === "Escape") {
      event.preventDefault();
      finish(false);
    }
  };
  const onBlur = () => finish(true);
  el.addEventListener("keydown", onKey);
  el.addEventListener("blur", onBlur);
}

// File icons: a page with a folded corner, the format written on it
const fileIcon = (format: string) =>
  `<svg viewBox="0 0 28 32" aria-hidden="true" class="file-icon"><path class="page" d="M5 2.5h12.5L24 9v19a1.5 1.5 0 0 1-1.5 1.5h-17A1.5 1.5 0 0 1 3.5 28V4A1.5 1.5 0 0 1 5 2.5z"/><path class="fold" d="M17.5 2.5V9H24"/><rect class="tag" x="0" y="14" width="26" height="12.5" rx="2.5"/><text x="13" y="23.6" text-anchor="middle">${format}</text></svg>`;
const SHARE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" class="share-icon"><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5"/><path d="M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/></svg>';

/** Opens the device's own share menu with the song's MP3. */
async function shareSong(song: SavedSong, fileName: string) {
  const text = `"${song.title}", made free at freeaimusicmaker.com`;
  try {
    const mp3 = await makeMp3(song);
    const file = new File([mp3], fileName, { type: "audio/mpeg" });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: song.title, text });
      track("share", { how: "file" });
      return;
    }
    if (navigator.share) {
      // This device can't pass files on: share the site instead
      await navigator.share({ title: song.title, text, url: "https://freeaimusicmaker.com/" });
      track("share", { how: "link" });
      return;
    }
    // No share menu here (some desktop browsers): save the MP3 to send yourself
    saveFile(mp3, fileName);
    showError("This browser has no share menu, so the MP3 was downloaded for you to send.");
    track("share", { how: "download" });
  } catch (error) {
    // Closing the share menu is not an error
    if (!(error instanceof DOMException && error.name === "AbortError")) console.warn("Share failed", error);
  }
}

const EDIT_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>';
const AGAIN_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v4.5h-4.5"/></svg>';
const TRASH_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg>';

/** A round icon button; `badge` is a short label shown next to the icon (e.g. MP3). */
function iconButton(icon: string, badge: string, label: string, onClick: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = badge ? "song-btn has-badge" : "song-btn";
  button.innerHTML = icon + (badge ? `<span>${badge}</span>` : "");
  button.title = label;
  button.setAttribute("aria-label", label);
  button.addEventListener("click", onClick);
  return button;
}

// Songs already on the page are left alone, so a song that is playing keeps
// playing when a new one arrives.
// Three songs at first; "Show more" reveals five at a time.
const FIRST_SONGS = 3;
const MORE_SONGS = 5;
let visibleSongs = FIRST_SONGS;
const showMoreBtn = $<HTMLButtonElement>("show-more");
showMoreBtn.addEventListener("click", () => {
  track("show_more");
  visibleSongs += MORE_SONGS;
  void renderSongs();
});

async function renderSongs(freshId?: string) {
  const songs = await listSongs();
  const hiddenCount = Math.max(0, songs.length - visibleSongs);
  showMoreBtn.hidden = hiddenCount === 0;
  showMoreBtn.innerHTML = `Show ${Math.min(MORE_SONGS, hiddenCount)} more <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>`;
  songsEmpty.hidden = true;
  songsSection.hidden = songs.length === 0;
  const count = $<HTMLSpanElement>("songs-count");
  count.innerHTML = `${songs.length}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg>`;
  count.title = `${songs.length} ${songs.length === 1 ? "song" : "songs"}`;
  count.setAttribute("aria-label", count.title);

  const keep = new Set(songs.map((song) => song.id));
  for (const [id, node] of songNodes) {
    if (keep.has(id)) continue;
    node.audio.pause();
    if (playing?.audio === node.audio) playing = undefined;
    node.li.remove();
    for (const url of node.urls) URL.revokeObjectURL(url);
    songNodes.delete(id);
  }

  // Songs with the same name are told apart by number, oldest first
  const byName = new Map<string, SavedSong[]>();
  for (const song of [...songs].reverse()) byName.set(song.title, [...(byName.get(song.title) ?? []), song]);

  let previous: Element | null = null;
  let index = 0;
  for (const song of songs) {
    let node = songNodes.get(song.id);
    if (!node) {
      node = buildSong(song);
      songNodes.set(song.id, node);
    }
    node.li.className = song.id === freshId ? "song fresh" : "song";
    const same = byName.get(song.title) ?? [];
    node.setNumber(same.length > 1 ? same.indexOf(song) + 1 : undefined);
    node.li.hidden = index >= visibleSongs;
    index += 1;
    const expected: Element | null = previous ? previous.nextElementSibling : songList.firstElementChild;
    if (expected !== node.li) songList.insertBefore(node.li, expected);
    previous = node.li;
  }
}

// A themed player instead of the browser's default one. Only one song plays at a time.
let playing: { audio: HTMLAudioElement; button: HTMLButtonElement } | undefined;
const PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>';

function createPlayer(src: string, duration: number, title: string): { wrap: HTMLElement; audio: HTMLAudioElement } {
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
      if (!audio.dataset.tracked) {
        audio.dataset.tracked = "1";
        track("play", { seconds: Math.round(duration) });
      }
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

  const skip = (seconds: number) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "seek-skip";
    const back = seconds < 0;
    b.innerHTML =
      `<svg viewBox="0 0 32 32" aria-hidden="true"><path d="${back ? "M8 9a10 10 0 1 1-2.5 9" : "M24 9a10 10 0 1 0 2.5 9"}"/><path d="${back ? "M8 4v5h5" : "M24 4v5h-5"}"/></svg>` +
      `<span>${Math.abs(seconds)}</span>`;
    const label = `${back ? "Back" : "Forward"} ${Math.abs(seconds)} seconds`;
    b.title = label;
    b.setAttribute("aria-label", label);
    b.addEventListener("click", () => {
      audio.currentTime = Math.min(Math.max(0, audio.currentTime + seconds), Math.max(0, total() - 0.05));
      paint();
    });
    return b;
  };

  // Controls in the middle, like a music app: skips either side of play
  const transport = document.createElement("div");
  transport.className = "transport";
  const skips = [skip(-15), skip(-10), skip(-5), skip(5), skip(10), skip(15)];
  // Tucked behind the play button while paused; each one slides
  // out from the button's centre. --shift is its distance from there.
  skips.forEach((b, i) => {
    const side = i < 3 ? 1 : -1;
    const steps = i < 3 ? 2 - i : i - 3; // 0 nearest the button
    b.style.setProperty("--shift", `${side * (57 + steps * 38)}px`);
    b.style.setProperty("--delay", `${steps * 40}ms`);
  });
  transport.append(skips[0]!, skips[1]!, skips[2]!, button, skips[3]!, skips[4]!, skips[5]!);
  const setOpen = (open: boolean) => transport.classList.toggle("open", open);
  audio.addEventListener("play", () => setOpen(true));
  audio.addEventListener("pause", () => setOpen(false)); // also fires when a song ends
  wrap.append(seek, time, volumeControl(audio));

  const outer = document.createElement("div");
  outer.className = "player-wrap";
  outer.append(transport, wrap);
  return { wrap: outer, audio };
}

// ---------- volume: one setting shared by every song, remembered ----------

const VOLUME_KEY = "songgen:volume";
let volume = 1;
let muted = false;
try {
  const saved = JSON.parse(localStorage.getItem(VOLUME_KEY) ?? "null") as { volume: number; muted: boolean } | null;
  if (saved) {
    volume = Math.min(1, Math.max(0, saved.volume));
    muted = saved.muted === true;
  }
} catch {
  /* defaults */
}
const volumeListeners = new Set<() => void>();
function setVolume(next: number, nextMuted: boolean) {
  volume = Math.min(1, Math.max(0, next));
  muted = nextMuted;
  try {
    localStorage.setItem(VOLUME_KEY, JSON.stringify({ volume, muted }));
  } catch {
    /* not remembered */
  }
  for (const listener of volumeListeners) listener();
}

// Waves grow with the volume: none when muted (a cross), then one, two or three
const SPEAKER = (level: number) => {
  const waves =
    level === 0
      ? '<path d="M15.5 9.5l5 5M20.5 9.5l-5 5"/>'
      : [
          '<path d="M14.5 10a3 3 0 0 1 0 4"/>',
          level > 0.33 ? '<path d="M17 7.8a6 6 0 0 1 0 8.4"/>' : "",
          level > 0.66 ? '<path d="M19.5 5.5a9.2 9.2 0 0 1 0 13"/>' : "",
        ].join("");
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9.5h3.5L11 5.5v13l-4.5-4H3z"/>${waves}</svg>`;
};

/** A speaker button; hovering (or focusing) it shows an upright slider above. */
function volumeControl(audio: HTMLAudioElement): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "volume";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "volume-btn";
  const pop = document.createElement("div");
  pop.className = "volume-pop";
  const slider = document.createElement("input");
  slider.type = "range";
  slider.min = "0";
  slider.max = "100";
  slider.setAttribute("aria-label", "Volume");
  pop.append(slider);
  wrap.append(pop, button);

  const paint = () => {
    const level = muted ? 0 : volume;
    audio.volume = volume;
    audio.muted = muted;
    slider.value = String(Math.round(level * 100));
    slider.style.setProperty("--p", `${level * 100}%`);
    button.innerHTML = SPEAKER(level);
    wrap.classList.toggle("is-muted", level === 0);
    const label = level === 0 ? "Unmute" : "Mute";
    button.setAttribute("aria-label", label);
    button.title = label;
  };
  paint();
  volumeListeners.add(paint);
  button.addEventListener("click", () => {
    if (muted || volume === 0) setVolume(volume === 0 ? 0.8 : volume, false);
    else setVolume(volume, true);
  });
  slider.addEventListener("input", () => setVolume(Number(slider.value) / 100, false));
  // A mouse leaves focus on the slider after dragging; drop it so the bubble
  // closes. Keyboard users keep it open while they tab through.
  wrap.addEventListener("pointerleave", (event) => {
    if (event.pointerType !== "touch" && wrap.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  });
  return wrap;
}

// Light / dark switch, remembered in this browser
// A language picked in the menu is remembered; the menu closes on a click elsewhere
const langMenu = document.querySelector<HTMLDetailsElement>(".lang-menu");
document.addEventListener("click", (event) => {
  const link = (event.target as HTMLElement).closest<HTMLAnchorElement>("a[data-lang]");
  if (!link) return;
  try {
    localStorage.setItem("songgen:lang", link.dataset.lang!);
  } catch {
    /* private mode */
  }
});
document.addEventListener("click", (event) => {
  if (langMenu?.open && !langMenu.contains(event.target as Node)) langMenu.open = false;
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && langMenu?.open) langMenu.open = false;
});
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
  track("theme", { to: next });
  try {
    localStorage.setItem("theme", next);
  } catch {
    /* private mode: the switch still works for this visit */
  }
});

track("view", {
  path: location.pathname,
  lang: navigator.language,
  w: screen.width,
  theme: document.documentElement.dataset.theme ?? "light",
  brave: Boolean((navigator as Navigator & { brave?: unknown }).brave),
});
void checkGpu();

// Start the engine's worker early (it does nothing until asked). The page then
// keeps working even if the site is updated while it is open.
const whenIdle: (run: () => void) => void =
  "requestIdleCallback" in window ? (run) => window.requestIdleCallback(run, { timeout: 4000 }) : (run) => window.setTimeout(run, 1500);
whenIdle(() => {
  if (gpuSupported) getWorker();
});
void checkSetup();
void renderSongs();
void updateStorage();
