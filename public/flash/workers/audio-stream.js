// audio-stream.js: the ACE Music v1 Flash audio model (DiT) and decoder, kept loaded between
// songs. It starts on the first window of music tokens while the language model is still
// writing the rest, then decodes the whole latent to 48 kHz stereo.
// Based on ace-open-music's workers/audio-worker.js (Apache-2.0); changed for freeaimusicmaker.com.
import createAceAudio from '../wasm/ace_audio.js?v=4';

const VERSION = 4;
let M = null;
let ditFileLoaded = null;
let decLoaded = false;
let cancelled = false;
let warming = Promise.resolve();
let job = null; // { tokens: Int32Array, have, total, ended, wake }
let windowIdx = 0;
let windowCount = 1;

globalThis.__aceAudioLoadProgress = () => {};
globalThis.__aceAudioStep = (step, totalSteps) =>
  self.postMessage({ type: 'dit_step', window: windowIdx + 1, totalWindows: windowCount, step, totalSteps });
globalThis.__aceDecProgress = (done, total) => self.postMessage({ type: 'dec_progress', done, total });

function allocStr(str) {
  const n = M.lengthBytesUTF8(str) + 1;
  const ptr = Number(M._malloc(n));
  M.stringToUTF8(str, ptr, n);
  return ptr;
}
const readStr = (ptr) => M.UTF8ToString(Number(ptr));

async function ensureModule() {
  if (M) return;
  M = await createAceAudio({
    locateFile: (p) => new URL(`../wasm/${p}?v=${VERSION}`, import.meta.url).href,
    print: (s) => self.postMessage({ type: 'log', text: s }),
    printErr: (s) => self.postMessage({ type: 'log', text: s }),
  });
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('ace-music-v1-flash');
  const files = [];
  for await (const handle of dir.values()) if (handle.kind === 'file') files.push(await handle.getFile());
  M.FS.mkdir('/models');
  M.FS.mount(M.WORKERFS, { files }, '/models');
}

async function ensureDit(ditFile) {
  if (ditFileLoaded === ditFile) return;
  if (ditFileLoaded) await M._dit_web_free();
  ditFileLoaded = null;
  const p = allocStr(`/models/${ditFile}`);
  const info = JSON.parse(readStr(await M._dit_web_load(BigInt(p))));
  M._free(p);
  if (!info.ok) throw new Error(info.error || 'DiT load failed');
  ditFileLoaded = ditFile;
}

async function ensureDecoder() {
  if (decLoaded) return;
  const p = allocStr('/models/audio-decoder-f16.gguf');
  const info = JSON.parse(readStr(await M._dec_web_load(BigInt(p))));
  M._free(p);
  if (!info.ok) throw new Error(info.error || 'Decoder load failed');
  decLoaded = true;
}

async function release() {
  if (!M) return;
  if (ditFileLoaded) await M._dit_web_free();
  if (decLoaded) await M._dec_web_free();
  ditFileLoaded = null;
  decLoaded = false;
}

/** Wait until the first `count` tokens are in, or the language model has finished. */
function waitFor(count) {
  return new Promise((resolve) => {
    const check = () => {
      if (cancelled || job.ended || job.have >= count) resolve();
      else job.wake = check;
    };
    check();
  });
}

async function render(msg) {
  const { seed, steps, ditFile, mobileMode, promptIds, lyricIds, keepLoaded } = msg;
  const together = msg.streaming !== false && !mobileMode;
  const t0 = performance.now();
  await ensureModule();
  self.postMessage({ type: 'status', phase: 'dit_load' });
  // On small graphics chips only one model fits at a time
  if (mobileMode && decLoaded) {
    await M._dec_web_free();
    decLoaded = false;
  }
  await ensureDit(ditFile);
  // With room for both, the decoder turns each finished stretch into sound while the rest is made
  const streaming = together;
  if (streaming) await ensureDecoder();
  if (cancelled) throw new Error('Cancelled');

  self.postMessage({ type: 'status', phase: 'dit_cond' });
  for (const [isLyric, ids] of [[0, promptIds], [1, lyricIds]]) {
    const ptr = Number(M._malloc(ids.byteLength));
    M.HEAP32.set(ids, ptr >> 2);
    const r = JSON.parse(readStr(await M._dit_web_encode(isLyric, BigInt(ptr), ids.length)));
    M._free(ptr);
    if (!r.ok) throw new Error(r.error || 'Text encode failed');
  }

  // Windows of about 30 seconds; each after the first re-renders a short overlap so it
  // continues the one before
  const WINDOW = mobileMode ? 160 : 768;
  const STRIDE = mobileMode ? 112 : 512;
  const OVERLAP = mobileMode ? 48 : 256;
  const REDO = mobileMode ? 8 : 16;
  const latent = new Float32Array(job.total * 128);
  const outFloatsPtr = Number(M._malloc(8));
  const pieces = [];
  let samples = 0; // stereo frames of audio decoded so far
  let decSeconds = 0;
  const decodeKnown = async (known) => {
    const t = performance.now();
    const inPtr = Number(M._malloc(known * 128 * 4));
    M.HEAPF32.set(latent.subarray(0, known * 128), inPtr >> 2);
    const pcmPtr = Number(await M._dec_web_decode_known(BigInt(inPtr), known, samples, BigInt(outFloatsPtr)));
    M._free(inPtr);
    const n = M.HEAP32[outFloatsPtr >> 2];
    if (pcmPtr && n > 0) {
      pieces.push(M.HEAPF32.slice(pcmPtr >> 2, (pcmPtr >> 2) + n));
      samples += n / 2;
    }
    decSeconds += (performance.now() - t) / 1000;
  };
  const tDit = performance.now();
  let start = 0;
  windowIdx = 0;
  while (true) {
    windowCount = Math.max(1, Math.ceil(Math.max(0, job.total - WINDOW) / STRIDE) + 1);
    let end = Math.min(job.total, start + WINDOW);
    await waitFor(end);
    if (cancelled) throw new Error('Cancelled');
    end = Math.min(job.total, start + WINDOW);
    if (start >= end) break;
    const len = end - start;
    const refFrames = start === 0 ? 0 : OVERLAP;
    self.postMessage({ type: 'status', phase: 'dit_run', window: windowIdx + 1 });

    const tokPtr = Number(M._malloc(len * 4));
    M.HEAP32.set(job.tokens.subarray(start, end), tokPtr >> 2);
    let refPtr = 0;
    if (refFrames > 0) {
      const ref = latent.subarray(start * 128, (start + refFrames) * 128);
      refPtr = Number(M._malloc(ref.byteLength));
      M.HEAPF32.set(ref, refPtr >> 2);
    }
    const latPtr = Number(
      await M._dit_web_generate(BigInt(tokPtr), len, BigInt(refPtr), refFrames, (seed + windowIdx) >>> 0, 0,
        refFrames > 0 ? REDO : 0, steps || 12, 0, BigInt(outFloatsPtr)),
    );
    M._free(tokPtr);
    if (refPtr) M._free(refPtr);
    const n = M.HEAP32[outFloatsPtr >> 2];
    if (!latPtr || n !== len * 128) throw new Error(`DiT returned unexpected latent size: ${n}`);
    latent.set(M.HEAPF32.subarray(latPtr >> 2, (latPtr >> 2) + n), start * 128);
    windowIdx++;
    if (end >= job.total) break;
    start += STRIDE;
    // Everything before the next window's start is final now
    if (streaming) await decodeKnown(start);
  }
  const ditSeconds = (performance.now() - tDit) / 1000;
  const frames = job.total;
  if (frames < 16) throw new Error('Too few music tokens generated');

  if (mobileMode || !keepLoaded) {
    await M._dit_web_free();
    ditFileLoaded = null;
  }
  if (cancelled) throw new Error('Cancelled');

  self.postMessage({ type: 'status', phase: 'dec_load' });
  await ensureDecoder();
  self.postMessage({ type: 'status', phase: 'dec_run' });
  const tDec = performance.now();
  const inPtr = Number(M._malloc(frames * 128 * 4));
  M.HEAPF32.set(latent.subarray(0, frames * 128), inPtr >> 2);
  const pcmPtr = Number(await M._dec_web_decode(BigInt(inPtr), frames, samples, 0, BigInt(outFloatsPtr)));
  M._free(inPtr);
  const nPcm = M.HEAP32[outFloatsPtr >> 2];
  M._free(outFloatsPtr);
  if (pcmPtr && nPcm > 0) pieces.push(M.HEAPF32.slice(pcmPtr >> 2, (pcmPtr >> 2) + nPcm));
  const totalFloats = pieces.reduce((a, p) => a + p.length, 0);
  if (totalFloats <= 0) throw new Error('Audio decoder returned empty PCM');
  const pcm = new Float32Array(totalFloats);
  let at = 0;
  for (const p of pieces) {
    pcm.set(p, at);
    at += p.length;
  }
  decSeconds += (performance.now() - tDec) / 1000;
  if (mobileMode || !keepLoaded) {
    await M._dec_web_free();
    decLoaded = false;
  }
  self.postMessage(
    { type: 'done', pcm, sampleRate: 48000, channels: 2, ditSeconds, decSeconds, seconds: (performance.now() - t0) / 1000 },
    [pcm.buffer],
  );
}

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (msg.type === 'cancel') {
    cancelled = true;
    job?.wake?.();
    return;
  }
  if (msg.type === 'release') {
    await release();
    self.postMessage({ type: 'released' });
    return;
  }
  if (msg.type === 'tokens') {
    if (!job) return;
    const room = job.tokens.length - job.have;
    job.tokens.set(msg.ids.subarray(0, room), job.have);
    job.have += Math.min(room, msg.ids.length);
    const wake = job.wake;
    job.wake = null;
    wake?.();
    return;
  }
  if (msg.type === 'end') {
    if (!job) return;
    job.ended = true;
    job.total = Math.min(job.total, job.have);
    const wake = job.wake;
    job.wake = null;
    wake?.();
    return;
  }
  if (msg.type === 'warm') {
    try {
      const prev = warming;
      warming = prev.then(async () => {
        await ensureModule();
        await ensureDit(msg.ditFile);
        await ensureDecoder();
      });
      await warming;
    } catch {
      /* the song itself will report it */
    }
    return;
  }
  if (msg.type !== 'begin') return;
  await warming.catch(() => {});
  cancelled = false;
  job = { tokens: new Int32Array(msg.total), have: 0, total: msg.total, ended: false, wake: null };
  try {
    await render(msg);
  } catch (err) {
    self.postMessage({ type: 'error', error: String(err?.message || err) });
  } finally {
    job = null;
  }
};
