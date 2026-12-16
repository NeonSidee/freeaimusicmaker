// Parallel read-ahead for model downloads.
//
// The engine asks for weights one range at a time and waits for each before
// asking for the next, so a single connection is idle while weights are
// uploaded to the GPU and saved. This source splits files into fixed chunks,
// downloads several at once ahead of where the engine is reading, and hands
// back exactly the bytes asked for.
import type { ModelFileInfo, ModelSource } from "@zeon.net/ace-step-webgpu/core";

const CHUNK = 16 * 1024 * 1024; // 16 MiB per request
const AHEAD = 24; // chunks kept in flight / buffered ahead (~384 MiB), so the line stays busy while the engine is
const PARALLEL = 6; // simultaneous requests
// A phone's browser tab has little memory: buffer far less there
const LEAN_AHEAD = 2;
const LEAN_PARALLEL = 3;

/** Every source made, so their buffers can be handed back when a song is done. */
const made = new Set<ReadAheadSource>();

/**
 * Drop everything buffered for download. Chunks fetched ahead but never asked
 * for (the unused end of a file) would otherwise sit in memory for as long as
 * the page is open.
 */
export function releaseReadAhead() {
  for (const source of made) source.release();
}

let lean = false;
/** Buffer little and fetch gently, for devices with little memory. */
export function setLeanReadAhead(on: boolean) {
  lean = on;
}
const SMALL = 1024 * 1024; // tiny reads (headers) go straight through
// Files this small are read tensor by tensor, hundreds of tiny reads that would
// each be their own slow request. They are fetched in chunks instead and kept
// until the engine moves on to another file.
const SMALL_FILE = 512 * 1024 * 1024;

interface Chunk {
  promise: Promise<ArrayBuffer>;
}

export class ReadAheadSource implements ModelSource {
  readonly id: string;
  private chunks = new Map<string, Chunk>();
  private sizes = new Map<string, Promise<number>>();
  private queue: (() => void)[] = [];
  private active = 0;
  private controller = new AbortController();
  private currentPath = "";

  constructor(private readonly inner: ModelSource) {
    this.id = inner.id;
    made.add(this);
  }

  release() {
    this.reset();
    this.currentPath = "";
  }

  readText(path: string, signal?: AbortSignal) {
    return this.inner.readText(path, signal);
  }
  readJson(path: string, signal?: AbortSignal) {
    return this.inner.readJson(path, signal);
  }
  stat(path: string, signal?: AbortSignal): Promise<ModelFileInfo> {
    return this.inner.stat(path, signal);
  }

  private size(path: string, signal?: AbortSignal): Promise<number> {
    let size = this.sizes.get(path);
    if (!size) {
      size = this.inner.stat(path, signal).then((info) => info.byteLength);
      size.catch(() => this.sizes.delete(path));
      this.sizes.set(path, size);
    }
    return size;
  }

  // Runs at most PARALLEL fetches at a time, nearest chunks first (FIFO).
  private limit<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const run = () => {
        this.active++;
        task()
          .then(resolve, reject)
          .finally(() => {
            this.active--;
            this.queue.shift()?.();
          });
      };
      if (this.active < (lean ? LEAN_PARALLEL : PARALLEL)) run();
      else this.queue.push(run);
    });
  }

  private chunk(path: string, index: number, fileSize: number): Promise<ArrayBuffer> {
    const key = `${path}#${index}`;
    const existing = this.chunks.get(key);
    if (existing) return existing.promise;
    const start = index * CHUNK;
    const end = Math.min(fileSize, start + CHUNK);
    const signal = this.controller.signal;
    const promise = this.limit(async () => {
      signal.throwIfAborted();
      try {
        return await this.inner.readRange(path, start, end, signal);
      } catch (error) {
        if (signal.aborted) throw error;
        // One quiet retry for a dropped connection
        return await this.inner.readRange(path, start, end, signal);
      }
    });
    promise.catch(() => this.chunks.delete(key));
    this.chunks.set(key, { promise });
    return promise;
  }

  private reset() {
    this.controller.abort();
    this.controller = new AbortController();
    this.chunks.clear();
    this.queue = [];
  }

  async readRange(path: string, start: number, end: number, signal?: AbortSignal): Promise<ArrayBuffer> {
    if (end <= start) return new ArrayBuffer(0);
    if (signal?.aborted) this.reset();
    signal?.throwIfAborted();
    const onAbort = () => this.reset();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const fileSize = await this.size(path, signal);
      const smallFile = fileSize <= SMALL_FILE;
      if (!smallFile && end - start <= SMALL) return await this.inner.readRange(path, start, end, signal);
      if (path !== this.currentPath) {
        // Moved to another file: drop the old file's buffered chunks
        for (const key of this.chunks.keys()) if (!key.startsWith(`${path}#`)) this.chunks.delete(key);
        this.currentPath = path;
      }
      const first = Math.floor(start / CHUNK);
      const last = Math.floor((end - 1) / CHUNK);
      const lastInFile = Math.floor((fileSize - 1) / CHUNK);
      const needed: Promise<ArrayBuffer>[] = [];
      for (let i = first; i <= last; i++) needed.push(this.chunk(path, i, fileSize));
      // A small file is read in no particular order and often only in part: look less far ahead
      const ahead = smallFile ? 1 : lean ? LEAN_AHEAD : AHEAD;
      for (let i = last + 1; i <= Math.min(lastInFile, last + ahead); i++) void this.chunk(path, i, fileSize).catch(() => {});

      const parts = await Promise.all(needed);
      const out = new Uint8Array(end - start);
      let offset = 0;
      parts.forEach((part, n) => {
        const chunkStart = (first + n) * CHUNK;
        const from = Math.max(start, chunkStart) - chunkStart;
        const to = Math.min(end, chunkStart + part.byteLength) - chunkStart;
        out.set(new Uint8Array(part, from, to - from), offset);
        offset += to - from;
      });
      if (!smallFile || lean) {
        // Chunks fully behind this read won't be needed again (reads go forward)
        for (let i = first; i < last; i++) this.chunks.delete(`${path}#${i}`);
        if (end % CHUNK === 0) this.chunks.delete(`${path}#${last}`);
      }
      return out.buffer;
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }
}
