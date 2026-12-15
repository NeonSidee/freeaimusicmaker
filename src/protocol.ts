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
}

export type ToWorker =
  | { type: "generate"; jobId: string; settings: SongSettings; seed: number }
  | { type: "cancel" }
  | { type: "clearCache" }
  | { type: "release" };

export type FromWorker =
  | { type: "stage"; jobId: string; stage: string; completed: number; total: number }
  | { type: "download"; jobId: string; loadedBytes: number }
  | { type: "done"; jobId: string; seed: number; durationSeconds: number; wav: Blob; mp3: Blob }
  | { type: "error"; jobId: string; message: string }
  | { type: "cancelled"; jobId: string }
  | { type: "profile"; jobId: string; profile: unknown }
  | { type: "cacheCleared" }
  | { type: "deviceLost"; message: string };
