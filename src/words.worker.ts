// Listens to a finished song and writes down when each word is sung, so the
// lyrics can light up word by word. Runs on the visitor's graphics card.
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";
import type { HeardWord } from "./lyrics";

export const WORDS_MODEL = "onnx-community/whisper-large-v3-turbo_timestamped";

export type WordsRequest =
  | { type: "load" }
  | { type: "listen"; id: string; audio: Float32Array; language: string };
export type WordsReply =
  | { type: "progress"; loaded: number; total: number }
  | { type: "ready" }
  | { type: "words"; id: string; words: HeardWord[] }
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

const RATE = 16000;
const WINDOW = 30; // what the model hears at once
const HOP = 25; // windows overlap by 5 s so no word is cut in half
const MARGIN = 2.5; // in the overlap, each window keeps its own half

async function listen(audio: Float32Array, language: string): Promise<HeardWord[]> {
  const asr = await load();
  const seconds = audio.length / RATE;
  const words: HeardWord[] = [];
  for (let offset = 0; offset < seconds; offset += HOP) {
    const slice = audio.subarray(Math.floor(offset * RATE), Math.min(audio.length, Math.floor((offset + WINDOW) * RATE)));
    if (slice.length < RATE) break;
    const out = (await asr(slice, {
      language,
      task: "transcribe",
      return_timestamps: "word",
      max_new_tokens: 200,
    } as never)) as { chunks?: { text: string; timestamp: [number, number | null] }[] };
    const keepFrom = offset === 0 ? 0 : offset + MARGIN;
    const keepTo = offset + WINDOW >= seconds ? Infinity : offset + HOP + MARGIN;
    for (const chunk of out.chunks ?? []) {
      const s = offset + chunk.timestamp[0];
      const e = offset + (chunk.timestamp[1] ?? chunk.timestamp[0] + 0.3);
      if (s >= keepFrom && s < keepTo) words.push({ t: chunk.text.trim(), s: Math.round(s * 100) / 100, e: Math.round(e * 100) / 100 });
    }
  }
  return words;
}

self.onmessage = async (event: MessageEvent<WordsRequest>) => {
  const message = event.data;
  if (message.type === "load") {
    load().then(() => post({ type: "ready" }), (error) => post({ type: "error", message: String(error) }));
    return;
  }
  try {
    post({ type: "words", id: message.id, words: await listen(message.audio, message.language) });
  } catch (error) {
    post({ type: "error", id: message.id, message: String(error).slice(0, 300) });
  }
};
