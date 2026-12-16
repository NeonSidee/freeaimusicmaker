// Listens to a finished song and writes down when each word is sung, so the
// lyrics can light up word by word. Runs on the visitor's graphics card.
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";
import * as ort from "onnxruntime-web";
import { DemucsProcessor } from "demucs-web";
import { alignWords, type HeardWord, type Voiced } from "./lyrics";

export const WORDS_MODEL = "onnx-community/whisper-large-v3-turbo_timestamped";

export type WordsRequest =
  | { type: "load" }
  | { type: "listen"; id: string; left: Float32Array; right: Float32Array; language: string; lyrics: string };
export type WordsReply =
  | { type: "progress"; loaded: number; total: number }
  | { type: "ready" }
  | { type: "words"; id: string; words: HeardWord[]; voiced: Voiced }
  | { type: "error"; id?: string; message: string };

env.allowLocalModels = false;
const post = (message: WordsReply) => (self as unknown as Worker).postMessage(message);

let model: Promise<AutomaticSpeechRecognitionPipeline> | undefined;
function load(): Promise<AutomaticSpeechRecognitionPipeline> {
  if (!model) {
    const files = new Map<string, { loaded: number; total: number }>();
    // The library's types for pipeline() are too large for the checker; it is the speech pipeline
    const make = pipeline as unknown as (task: string, model: string, options: object) => Promise<AutomaticSpeechRecognitionPipeline>;
    model = make("automatic-speech-recognition", WORDS_MODEL, {
      device: "webgpu",
      dtype: { encoder_model: "q4", decoder_model_merged: "q4" },
      progress_callback: (info: { status: string; file?: string; loaded?: number; total?: number }) => {
        if (info.status !== "progress" || !info.file) return;
        files.set(info.file, { loaded: info.loaded ?? 0, total: info.total ?? 0 });
        let loaded = 0, total = 0;
        for (const f of files.values()) {
          loaded += f.loaded;
          total += f.total;
        }
        post({ type: "progress", loaded, total });
      },
    });
    model.catch(() => (model = undefined));
  }
  return model;
}

// ---- the voice on its own ----
// Over the full music the listening model misses about half the words. A
// separation model first lifts the voice out; on the voice alone it hears far
// more, and the voice's loudness shows exactly when someone is singing.
const VOICE_MODEL = "https://huggingface.co/timcsy/demucs-web-onnx/resolve/main/htdemucs_embedded.onnx";
const VOICE_RATE = 44100;
let separator: Promise<DemucsProcessor> | undefined;

async function voiceModel(): Promise<ArrayBuffer> {
  // Saved next to the listening model, so "Delete" clears both
  const cache = await caches.open("transformers-cache").catch(() => undefined);
  const saved = await cache?.match(VOICE_MODEL);
  if (saved) return saved.arrayBuffer();
  const response = await fetch(VOICE_MODEL);
  if (!response.ok) throw new Error(`voice model: ${response.status}`);
  const bytes = await response.arrayBuffer();
  await cache?.put(VOICE_MODEL, new Response(bytes, { headers: { "content-length": String(bytes.byteLength) } })).catch(() => {});
  return bytes;
}

function loadSeparator(): Promise<DemucsProcessor> {
  if (!separator) {
    separator = (async () => {
      const processor = new DemucsProcessor({ ort, sessionOptions: { executionProviders: ["webgpu"] } });
      await processor.loadModel(await voiceModel());
      return processor;
    })();
    separator.catch(() => (separator = undefined));
  }
  return separator;
}

/** When someone is singing: stretches where the voice is clearly there. */
function voicedParts(voice: Float32Array): Voiced {
  const frame = Math.round(VOICE_RATE * 0.05);
  const levels: number[] = [];
  for (let i = 0; i + frame <= voice.length; i += frame) {
    let sum = 0;
    for (let k = i; k < i + frame; k++) sum += voice[k]! * voice[k]!;
    levels.push(Math.sqrt(sum / frame));
  }
  const sorted = [...levels].sort((a, b) => a - b);
  const loud = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
  const floor = Math.max(0.004, loud * 0.14);
  const parts: [number, number][] = [];
  let start = -1;
  levels.forEach((level, i) => {
    if (level >= floor && start < 0) start = i;
    if ((level < floor || i === levels.length - 1) && start >= 0) {
      parts.push([start * 0.05, i * 0.05]);
      start = -1;
    }
  });
  // Breaths between words are still singing; stray blips are not
  const merged: [number, number][] = [];
  for (const part of parts) {
    const last = merged[merged.length - 1];
    if (last && part[0] - last[1] < 0.45) last[1] = part[1];
    else merged.push(part);
  }
  return merged.filter(([s, e]) => e - s >= 0.25).map(([s, e]) => [Math.round(s * 100) / 100, Math.round(e * 100) / 100]);
}

/** 44.1 kHz down to the 16 kHz the listening model takes. */
function to16k(voice: Float32Array): Float32Array {
  const ratio = VOICE_RATE / 16000;
  const out = new Float32Array(Math.floor(voice.length / ratio));
  let peak = 0;
  for (let i = 0; i < out.length; i++) {
    const from = Math.floor(i * ratio), to = Math.min(voice.length, Math.floor((i + 1) * ratio) + 1);
    let sum = 0;
    for (let k = from; k < to; k++) sum += voice[k]!;
    out[i] = sum / (to - from);
    peak = Math.max(peak, Math.abs(out[i]!));
  }
  if (peak > 0) for (let i = 0; i < out.length; i++) out[i]! /= peak * 1.05;
  return out;
}

const RATE = 16000;
const WINDOW = 30; // what the model hears at once
const HOP = 25; // windows overlap by 5 s so no word is cut in half
const MARGIN = 2.5; // in the overlap, each window keeps its own half

/**
 * One listen to audio[from..to] (seconds). The model sometimes loses its place
 * and stamps a run of words with one and the same time (the end of what it
 * heard); those words are flagged so they can be listened to again.
 */
async function hear(audio: Float32Array, from: number, to: number, language: string): Promise<{ words: HeardWord[]; junk: HeardWord[]; lost: boolean }> {
  const asr = await load();
  const slice = audio.subarray(Math.floor(from * RATE), Math.min(audio.length, Math.floor(to * RATE)));
  if (slice.length < RATE * 0.6) return { words: [], junk: [], lost: false };
  const length = slice.length / RATE;
  const out = (await asr(slice, {
    language,
    task: "transcribe",
    return_timestamps: "word",
    max_new_tokens: 200,
  } as never)) as { chunks?: { text: string; timestamp: [number, number | null] }[] };
  const chunks = out.chunks ?? [];
  const starts = chunks.map((c) => c.timestamp[0]);
  const bad = chunks.map((c, i) => {
    const t = starts[i]!;
    if (t >= length - 0.05) return true;
    // Three or more in a row at the very same moment
    let run = 1;
    for (let k = i - 1; k >= 0 && starts[k] === t; k--) run++;
    for (let k = i + 1; k < starts.length && starts[k] === t; k++) run++;
    return run >= 3;
  });
  const words: HeardWord[] = [];
  const junk: HeardWord[] = [];
  chunks.forEach((chunk, i) => {
    const s = from + chunk.timestamp[0];
    const e = from + (chunk.timestamp[1] ?? chunk.timestamp[0] + 0.3);
    (bad[i] ? junk : words).push({ t: chunk.text.trim(), s: Math.round(s * 100) / 100, e: Math.round(e * 100) / 100 });
  });
  return { words, junk, lost: junk.length >= 2 };
}

async function listen(audio: Float32Array, language: string, voiced: Voiced): Promise<HeardWord[]> {
  const seconds = audio.length / RATE;
  const words: HeardWord[] = [];
  for (let offset = 0; offset < seconds; offset += HOP) {
    if (seconds - offset < 1) break;
    const end = Math.min(seconds, offset + WINDOW);
    const keepFrom = offset === 0 ? 0 : offset + MARGIN;
    const keepTo = offset + WINDOW >= seconds ? Infinity : offset + HOP + MARGIN;
    const first = await hear(audio, offset, end, language);
    const kept = first.words.filter((w) => w.s >= keepFrom && w.s < keepTo);
    words.push(...kept);
    if (!first.lost) continue;
    // It lost its place part-way: listen again to each stretch of singing after
    // the last word it placed, one stretch at a time, which it follows far better
    let found = 0;
    let done = first.words.reduce((latest, w) => Math.max(latest, w.e), keepFrom);
    for (const [vs, ve] of voiced) {
      if (ve <= done + 0.3 || vs >= Math.min(end, keepTo)) continue;
      const from = Math.max(0, vs - 0.4, done - 0.15);
      const to = Math.min(seconds, ve + 0.4, from + WINDOW - 1);
      const again = await hear(audio, from, to, language);
      const fresh = again.words.filter((w) => w.s >= done - 0.05 && w.s < keepTo);
      words.push(...fresh);
      found += fresh.length;
      done = Math.max(done, to - 0.4, ...fresh.map((w) => w.e));
    }
    // Still no times for them: keep the words as heard, so the page knows they
    // were sung and shares the remaining singing out between them
    if (found === 0) words.push(...first.junk.map((w) => ({ ...w, s: Math.round(seconds * 100) / 100, e: Math.round(seconds * 100) / 100 })));
  }
  return words.sort((x, y) => x.s - y.s);
}

self.onmessage = async (event: MessageEvent<WordsRequest>) => {
  const message = event.data;
  if (message.type === "load") {
    load().then(() => post({ type: "ready" }), (error) => post({ type: "error", message: String(error) }));
    return;
  }
  try {
    const stems = await (await loadSeparator()).separate(message.left.slice(), message.right.slice());
    const { left, right } = stems.vocals;
    const voice = new Float32Array(left.length);
    for (let i = 0; i < voice.length; i++) voice[i] = (left[i]! + right[i]!) / 2;
    const voiced = voicedParts(voice);
    const seconds = message.left.length / VOICE_RATE;
    // How many lyric words a listening pass actually caught
    const caught = (words: HeardWord[]) =>
      alignWords(message.lyrics, words, seconds).reduce((n, line) => n + line.words.filter((w) => w.heard).length, 0);
    const total = message.lyrics.split(/\s+/).filter((w) => w && !/^\[.*\]$/.test(w)).length;
    let words = await listen(to16k(voice), message.language, voiced);
    // Heavy vocal effects can come out of the separation harder to follow:
    // then the full mix gets a listen too, and the better pass is kept
    if (caught(words) < total * 0.4) {
      const mix = new Float32Array(message.left.length);
      for (let i = 0; i < mix.length; i++) mix[i] = (message.left[i]! + message.right[i]!) / 2;
      const fromMix = await listen(to16k(mix), message.language, voiced);
      if (caught(fromMix) > caught(words)) words = fromMix;
    }
    post({ type: "words", id: message.id, words, voiced });
  } catch (error) {
    post({ type: "error", id: message.id, message: String(error).slice(0, 300) });
  }
};
