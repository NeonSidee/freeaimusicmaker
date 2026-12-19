// workers/audio-worker.js: Runs ACE Music V1 Flash DiT (Q4_K) + 48 kHz Decoder (F16) staged in WASM + WebGPU.
import createAceAudio from '../wasm/ace_audio.js?b=1797649525';

let cancelled = false;
let currentWindowIdx = 0;
let totalWindows = 1;

globalThis.__aceAudioLoadProgress = (frac) => {
  self.postMessage({ type: 'load_progress', progress: frac });
};
globalThis.__aceAudioStep = (step, totalSteps) => {
  self.postMessage({
    type: 'dit_step',
    window: currentWindowIdx + 1,
    totalWindows,
    step,
    totalSteps,
  });
};
globalThis.__aceDecProgress = (done, total) => {
  self.postMessage({ type: 'dec_progress', done, total });
};

function allocStr(M, str) {
  const n = M.lengthBytesUTF8(str) + 1;
  const ptr = Number(M._malloc(n));
  M.stringToUTF8(str, ptr, n);
  return ptr;
}

function readStr(M, ptr) {
  return M.UTF8ToString(Number(ptr));
}

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (msg.type === 'cancel') {
    cancelled = true;
    return;
  }
  if (msg.type !== 'run') return;

  cancelled = false;
  let M = null;

  try {
    const { musicTokens, promptIds, lyricIds, seed, steps, ditFile, mobileMode } = msg;
    const ditName = ditFile || 'dit-Q4_K.gguf';
    const totalFrames = musicTokens.length;
    if (totalFrames < 16) throw new Error('Too few music tokens generated');

    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('ace-music-v1-flash');
    const ditFileHandle = await (await dir.getFileHandle(ditName)).getFile();
    const decFile = await (await dir.getFileHandle('audio-decoder-f16.gguf')).getFile();

    M = await createAceAudio({
      locateFile: (p) => new URL(`../wasm/${p}?v=1797649525`, import.meta.url).href,
      print: (s) => self.postMessage({ type: 'log', text: s }),
      printErr: (s) => self.postMessage({ type: 'log', text: s }),
    });

    if (msg.schedDebug) M._web_sched_debug(msg.schedDebug);
    M.FS.mkdir('/models');
    M.FS.mount(M.WORKERFS, { files: [ditFileHandle, decFile] }, '/models');

    // === STAGE A: DiT ===
    self.postMessage({ type: 'status', phase: 'dit_load', message: `Uploading ${ditName} to WebGPU…` });
    const ditPathPtr = allocStr(M, `/models/${ditName}`);
    const ditResPtr = await M._dit_web_load(BigInt(ditPathPtr));
    M._free(ditPathPtr);
    const ditInfo = JSON.parse(readStr(M, ditResPtr));
    if (!ditInfo.ok) throw new Error(ditInfo.error || 'DiT load failed');
    self.postMessage({ type: 'log', text: `[DiT] Ready on ${ditInfo.backend}` });

    // Encode caption + lyrics once
    self.postMessage({ type: 'status', phase: 'dit_cond', message: 'Encoding prompt & lyrics…' });
    const encodeIds = async (isLyric, arr) => {
      const ptr = Number(M._malloc(arr.byteLength));
      M.HEAP32.set(arr, ptr >> 2);
      const r = await M._dit_web_encode(isLyric ? 1 : 0, BigInt(ptr), arr.length);
      M._free(ptr);
      const parsed = JSON.parse(readStr(M, r));
      if (!parsed.ok) throw new Error(parsed.error || 'Text encode failed');
    };
    await encodeIds(false, promptIds);
    await encodeIds(true, lyricIds);

    // Windowed DiT generation: smaller windows on mobile GPUs prevent VRAM/TDR VK_ERROR_DEVICE_LOST
    const WINDOW  = mobileMode ? 160 : 768;
    const STRIDE  = mobileMode ? 112 : 512;
    const OVERLAP = mobileMode ? 48  : 256;
    const REDO    = mobileMode ? 8   : 16;

    const windows = [];
    if (totalFrames <= WINDOW) {
      windows.push({ start: 0, end: totalFrames, refFrames: 0, redo: 0 });
    } else {
      let start = 0;
      while (start < totalFrames) {
        const end = Math.min(totalFrames, start + WINDOW);
        const refFrames = start === 0 ? 0 : OVERLAP;
        windows.push({ start, end, refFrames, redo: refFrames > 0 ? REDO : 0 });
        if (end >= totalFrames) break;
        start += STRIDE;
      }
    }
    totalWindows = windows.length;

    const stitchedLatent = new Float32Array(totalFrames * 128);
    const outFloatsPtr = Number(M._malloc(4));
    const tDit0 = performance.now();

    for (let w = 0; w < windows.length; w++) {
      if (cancelled) throw new Error('Cancelled');
      currentWindowIdx = w;
      const win = windows[w];
      const len = win.end - win.start;
      self.postMessage({
        type: 'status',
        phase: 'dit_run',
        message: `Rendering audio latents (window ${w + 1}/${windows.length})…`,
      });

      const tokSlice = musicTokens.subarray(win.start, win.end);
      const tokPtr = Number(M._malloc(tokSlice.byteLength));
      M.HEAP32.set(tokSlice, tokPtr >> 2);

      let refPtr = 0;
      if (win.refFrames > 0) {
        const refSlice = stitchedLatent.subarray(win.start * 128, (win.start + win.refFrames) * 128);
        refPtr = Number(M._malloc(refSlice.byteLength));
        M.HEAPF32.set(refSlice, refPtr >> 2);
      }

      const latPtr = Number(
        await M._dit_web_generate(
          BigInt(tokPtr),
          len,
          BigInt(refPtr),
          win.refFrames,
          (seed + w) >>> 0,
          0,
          win.redo,
          steps || 12,
          0,
          BigInt(outFloatsPtr)
        )
      );

      M._free(tokPtr);
      if (refPtr) M._free(refPtr);

      const nFloats = M.HEAP32[outFloatsPtr >> 2];
      if (!latPtr || nFloats !== len * 128) {
        throw new Error(`DiT returned unexpected latent size: ${nFloats}`);
      }
      const winLatent = M.HEAPF32.subarray(latPtr >> 2, (latPtr >> 2) + nFloats);
      stitchedLatent.set(winLatent, win.start * 128);
    }

    const ditSeconds = (performance.now() - tDit0) / 1000;

    // Free ALL DiT WebGPU buffers before loading the Audio Decoder!
    await M._dit_web_free();

    if (cancelled) throw new Error('Cancelled');

    // === STAGE B: 48 kHz Stereo Audio Decoder (F16) ===
    self.postMessage({ type: 'status', phase: 'dec_load', message: 'Loading 48 kHz Audio Decoder onto WebGPU…' });
    const decPathPtr = allocStr(M, '/models/audio-decoder-f16.gguf');
    const decResPtr = await M._dec_web_load(BigInt(decPathPtr));
    M._free(decPathPtr);
    const decInfo = JSON.parse(readStr(M, decResPtr));
    if (!decInfo.ok) throw new Error(decInfo.error || 'Decoder load failed');
    self.postMessage({ type: 'log', text: `[Decoder] Ready on ${decInfo.backend}` });

    self.postMessage({ type: 'status', phase: 'dec_run', message: 'Synthesizing 48 kHz stereo waveform…' });
    const tDec0 = performance.now();
    const latInPtr = Number(M._malloc(stitchedLatent.byteLength));
    M.HEAPF32.set(stitchedLatent, latInPtr >> 2);

    const pcmPtr = Number(
      await M._dec_web_decode(BigInt(latInPtr), totalFrames, 0, 0, BigInt(outFloatsPtr))
    );
    M._free(latInPtr);

    const nPcmFloats = M.HEAP32[outFloatsPtr >> 2];
    M._free(outFloatsPtr);
    if (!pcmPtr || nPcmFloats <= 0) {
      throw new Error('Audio decoder returned empty PCM');
    }

    // Copy PCM out of WASM heap into a transferable Float32Array
    const pcmCopy = new Float32Array(nPcmFloats);
    pcmCopy.set(M.HEAPF32.subarray(pcmPtr >> 2, (pcmPtr >> 2) + nPcmFloats));
    const decSeconds = (performance.now() - tDec0) / 1000;

    await M._dec_web_free();

    self.postMessage(
      {
        type: 'done',
        pcm: pcmCopy,
        sampleRate: 48000,
        channels: 2,
        ditSeconds,
        decSeconds,
      },
      [pcmCopy.buffer]
    );
  } catch (err) {
    try { if (M) { await M._dit_web_free(); await M._dec_web_free(); } } catch {}
    self.postMessage({ type: 'error', error: String(err?.message || err) });
  }
};
