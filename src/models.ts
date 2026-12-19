// Which checkpoints the site offers. Revisions are pinned so a cached
// download is never mixed with files from a newer upload.

export type ModelId = "standard" | "flash" | "hq";

export interface ModelInfo {
  readonly id: ModelId;
  readonly name: string;
  readonly detail: string;
  /** Rough first-time download, for the progress bar and the notice. */
  readonly approxBytes: number;
}

export const MODELS: Record<ModelId, ModelInfo> = {
  standard: {
    id: "standard",
    name: "Standard",
    detail: "Fast, and works on most gaming laptops and newer Macs.",
    approxBytes: 5.072e9, // measured: 1.103 GB shared + 3.969 GB of the music model actually read
  },
  flash: {
    id: "flash",
    name: "Flash",
    detail: "Newer music AI. Needs Chrome or Edge on a computer.",
    approxBytes: 2.66e9, // browsers cap GPU buffers at 2 GiB, so the smaller set (1.027 + 1.269 + 0.362 GB) is what nearly everyone gets
  },
  hq: {
    id: "hq",
    name: "High quality",
    detail: "Richer sound. Needs a powerful graphics card (12 GB or more) and a bigger first-time setup.",
    approxBytes: 10.5e9,
  },
};

export const BUNDLE_REPO = "ACE-Step/Ace-Step1.5";
export const BUNDLE_REVISION = "19671f406d603126926c1b7e2adc169acbcade22";
export const XL_TURBO_REPO = "ACE-Step/acestep-v15-xl-turbo";
export const XL_TURBO_REVISION = "d4a0b288b83ebb7e25a8c0b32c573c22e134e8ee";

/** The pieces every quality level uses (the text reader and the audio renderer). */
export const SHARED_APPROX_BYTES = 1.103e9; // measured: text reader 934 MB + audio decoder 169 MB

/** The lyrics helper: a small planning model, downloaded only when the option is on. */
export const PLANNER_REPO = "ACE-Step/acestep-5Hz-lm-0.6B";
export const PLANNER_REVISION = "148d8ea0225bdab342ee1ae3a354275ccd60ca80";
/** Appears in the name of every saved file of the helper. */
export const PLANNER_MARKER = "acestep-5Hz-lm-0.6B";
export const PLANNER_APPROX_BYTES = 1.326e9; // measured
/** Planned songs also read a part of the music model that plain songs leave alone. */
export const PLANNER_EXTRA_BYTES = 0.21e9; // the sketch decoder inside the music model (detokenizer), measured

export function formatGb(bytes: number): string {
  return `${(bytes / 1e9).toFixed(bytes >= 1e10 ? 0 : 1)} GB`;
}
