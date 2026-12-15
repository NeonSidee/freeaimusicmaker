/// <reference lib="webworker" />
// Turns a finished song's WAV into an MP3 in the background, so the song can
// be played the moment it is made and nothing waits on the encoder.
declare const self: DedicatedWorkerGlobalScope;

export interface Mp3Request {
  readonly id: string;
  readonly wav: Blob;
}
export type Mp3Reply = { id: string; mp3: Blob } | { id: string; error: string };

interface Pcm {
  channels: number;
  sampleRate: number;
  samples: Int16Array; // interleaved
}

function readWav(buffer: ArrayBuffer): Pcm {
  const view = new DataView(buffer);
  let channels = 2;
  let sampleRate = 48_000;
  let bits = 16;
  for (let offset = 12; offset + 8 <= buffer.byteLength; ) {
    const id = String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
    const size = view.getUint32(offset + 4, true);
    if (id === "fmt ") {
      channels = view.getUint16(offset + 10, true);
      sampleRate = view.getUint32(offset + 12, true);
      bits = view.getUint16(offset + 22, true);
    } else if (id === "data") {
      if (bits !== 16) throw new Error(`Expected 16-bit audio, got ${bits}-bit`);
      const length = Math.floor(Math.min(size, buffer.byteLength - offset - 8) / 2);
      // The data chunk may sit at an odd offset, so copy rather than view.
      const samples = new Int16Array(length);
      new Uint8Array(samples.buffer).set(new Uint8Array(buffer, offset + 8, length * 2));
      return { channels, sampleRate, samples };
    }
    offset += 8 + size + (size & 1);
  }
  throw new Error("No audio data in the song file");
}

async function encode(wav: Blob): Promise<Blob> {
  const { channels, sampleRate, samples } = readWav(await wav.arrayBuffer());
  const { Mp3Encoder } = await import("@breezystack/lamejs");
  const encoder = new Mp3Encoder(channels, sampleRate, 192);
  const frames = Math.floor(samples.length / channels);
  const block = 1152 * 20;
  const left = new Int16Array(block);
  const right = new Int16Array(block);
  const parts: BlobPart[] = [];
  for (let offset = 0; offset < frames; offset += block) {
    const n = Math.min(block, frames - offset);
    if (channels === 1) {
      left.set(samples.subarray(offset, offset + n));
    } else {
      for (let i = 0; i < n; i++) {
        left[i] = samples[(offset + i) * channels]!;
        right[i] = samples[(offset + i) * channels + 1]!;
      }
    }
    const chunk = channels === 1 ? encoder.encodeBuffer(left.subarray(0, n)) : encoder.encodeBuffer(left.subarray(0, n), right.subarray(0, n));
    if (chunk.length) parts.push(chunk.slice());
  }
  const tail = encoder.flush();
  if (tail.length) parts.push(tail.slice());
  return new Blob(parts, { type: "audio/mpeg" });
}

self.onmessage = (event: MessageEvent<Mp3Request>) => {
  const { id, wav } = event.data;
  encode(wav).then(
    (mp3) => self.postMessage({ id, mp3 } satisfies Mp3Reply),
    (error: unknown) => self.postMessage({ id, error: String(error) } satisfies Mp3Reply),
  );
};
