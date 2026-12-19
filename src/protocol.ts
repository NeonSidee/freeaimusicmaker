// Messages between the page and the engine worker.
import type { ModelId } from "./models";

export interface SongSettings {
  readonly style: string;
  readonly lyrics: string;
  readonly instrumental: boolean;
  readonly durationSeconds: number;
  readonly language: string;
  readonly bpm?: number | undefined;
  readonly keyscale?: string | undefined;
  readonly seed?: number | undefined;
  readonly fast: boolean;
  readonly model: ModelId;
  /** Plan the song with the lyrics helper first, so fewer words get skipped. */
  readonly plan?: boolean | undefined;
}

/** How much graphics memory the engine may keep hold of between steps and songs. */
/** "phone": nothing is kept loaded; every part is read from storage as it is needed. */
export type MemoryTier = "max" | "high" | "mid" | "low" | "phone";

export interface Tuning {
  readonly tier: MemoryTier;
  /** Ordinary memory the engine may use to avoid re-reading model parts from disk. */
  readonly hostBytes?: number | undefined;
  /** Run the engine's original slow path, to compare results when tuning. */
  readonly reference?: boolean | undefined;
  /** Fast kernels to hold back, e.g. "attention,vae". For tracking down a difference. */
  readonly fastOff?: string | undefined;
  /** Test only: hand the "Sound" text to the AI exactly as typed. */
  readonly rawSound?: boolean | undefined;
  /** Test only: schedule shift (1 to 5) and number of steps. */
  readonly shift?: number | undefined;
  readonly steps?: number | undefined;
  /** Test only: push the song harder toward the "Sound" text (two passes per step). */
  readonly guidance?: number | undefined;
  /** Pretend the first attempt failed this way, to exercise the fallbacks. */
  readonly simulate?: "memory" | "check" | undefined;
  /** Test only: Flash file set and the mobile-safe paths for its two halves. */
  readonly flash?: { files?: "desktop" | "mobile"; lmLight?: boolean; ditLight?: boolean } | undefined;
}

export type ToWorker =
  | { type: "generate"; jobId: string; settings: SongSettings; seed: number; tuning: Tuning }
  | { type: "warm"; model: ModelId; tuning: Tuning }
  | { type: "cancel" }
  | { type: "clearCache" }
  | { type: "release" };

export type FromWorker =
  | { type: "stage"; jobId: string; stage: string; completed: number; total: number }
  | { type: "download"; jobId: string; loadedBytes: number }
  | { type: "done"; jobId: string; seed: number; durationSeconds: number; wav: Blob }
  | { type: "error"; jobId: string; message: string }
  | { type: "cancelled"; jobId: string }
  | { type: "profile"; jobId: string; profile: unknown }
  | { type: "tier"; tier: MemoryTier }
  | { type: "engine"; reference: true; reason: string; /** Tied to this song's options: not worth remembering. */ passing?: boolean }
  | { type: "cacheCleared" }
  | { type: "deviceLost"; message: string };
