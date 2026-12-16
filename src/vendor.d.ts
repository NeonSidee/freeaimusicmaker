// Libraries that ship without usable type declarations.
declare module "onnxruntime-web";
declare module "demucs-web" {
  interface Stem {
    left: Float32Array;
    right: Float32Array;
  }
  export class DemucsProcessor {
    constructor(options: { ort: unknown; sessionOptions?: object });
    loadModel(model: ArrayBuffer | string): Promise<unknown>;
    separate(left: Float32Array, right: Float32Array): Promise<{ drums: Stem; bass: Stem; other: Stem; vocals: Stem }>;
  }
}
