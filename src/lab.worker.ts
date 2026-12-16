// Test tool, never used by the page itself: judges what a finished song sounds
// like, so changes to how the "Sound" text is handled can be measured instead
// of guessed. Started only from the console (window.__lab).
import { env, pipeline } from "@huggingface/transformers";

env.allowLocalModels = false;

type Scores = { label: string; score: number }[];
type Classifier = (audio: Float32Array, labels: string[], options: { hypothesis_template: string }) => Promise<Scores>;
let classifier: Promise<Classifier> | undefined;

const RATE = 48_000;
const WINDOW = 10 * RATE; // the listening model takes ten seconds at a time

self.onmessage = async (event: MessageEvent<{ id: number; audio: Float32Array; labels: string[] }>) => {
  const { id, audio, labels } = event.data;
  try {
    classifier ??= (pipeline as unknown as (task: string, model: string, options: object) => Promise<Classifier>)(
      "zero-shot-audio-classification",
      "Xenova/larger_clap_music_and_speech",
      { device: "webgpu", dtype: "fp32" },
    );
    const listen = await classifier;
    const totals = new Map<string, number>(labels.map((label) => [label, 0]));
    let windows = 0;
    // Skip the first seconds (intros say little about the style), then every ten seconds
    for (let start = Math.min(4 * RATE, Math.max(0, audio.length - WINDOW)); start + WINDOW <= audio.length || windows === 0; start += WINDOW) {
      const scores = await listen(audio.slice(start, start + WINDOW), labels, { hypothesis_template: "{}" });
      for (const { label, score } of scores) totals.set(label, (totals.get(label) ?? 0) + score);
      windows += 1;
      if (start + WINDOW >= audio.length) break;
    }
    const scores = labels.map((label) => Math.round(((totals.get(label) ?? 0) / windows) * 1000) / 1000);
    self.postMessage({ id, scores, windows });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
