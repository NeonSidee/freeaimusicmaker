// lm-stream.js: the ACE Music v1 Flash language model, kept loaded between songs, sending its
// music tokens out in small batches while it writes them so the audio can start early.
// Based on ace-open-music's workers/lm-worker.js (Apache-2.0); changed for freeaimusicmaker.com.
import createAceLm from '../wasm/ace_lm.js?v=3';

const VERSION = 3;
let cancelled = false;
let M = null;
let loaded = null; // { file, loopDepth, nCtx, info }

globalThis.__aceCancelled = () => cancelled;
globalThis.__aceLmLoadProgress = (frac) => self.postMessage({ type: 'load_progress', progress: frac });
globalThis.__aceLmProgress = (count, limit, isMusic) =>
  self.postMessage({ type: 'token_progress', count, limit, isMusic: !!isMusic });

let firstMusic = 0;
globalThis.__aceLmTokens = (ptr, n) => {
  const start = Number(ptr) / 4;
  const ids = new Int32Array(n);
  for (let i = 0; i < n; i++) ids[i] = M.HEAP32[start + i] - firstMusic;
  self.postMessage({ type: 'tokens', ids }, [ids.buffer]);
};

function allocStr(str) {
  const n = M.lengthBytesUTF8(str) + 1;
  const ptr = Number(M._malloc(n));
  M.stringToUTF8(str, ptr, n);
  return ptr;
}
const readStr = (ptr) => M.UTF8ToString(Number(ptr));

function isInstrumental(lyrics) {
  const text = String(lyrics || '');
  if (!text.trim()) return true;
  for (const raw of text.split(/\r?\n/)) {
    const s = raw.trim();
    if (!s) continue;
    if (/^\[\s*\*\s*\]$/.test(s)) continue;
    if (/^(?:\[\d{1,2}:\d{2}\]\s*)*(?:\[[^\]]+\]\s*)+$/.test(s)) continue;
    return false;
  }
  return true;
}

function buildUserPrompt(caption, lyrics) {
  const normLyrics = isInstrumental(lyrics)
    ? '[Instrumental]'
    : lyrics.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).join('\n');
  return `# Caption\n${caption.trim()}\n\n# Lyric\n${normLyrics}\n`.slice(0, 4096);
}

function buildChatPrompt(userPrompt) {
  const sys = '# Instruction\nGenerate audio semantic tokens based on the given conditions:';
  return `<|im_start|>system\n${sys}<|im_end|>\n<|im_start|>user\n${userPrompt}<|im_end|>\n<|im_start|>assistant\n`;
}

function parsePlanYaml(text) {
  const body = text.replace(/<\/?think>/g, '').trim();
  const out = {};
  for (const line of body.split(/\r?\n/)) {
    const m = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!m) continue;
    const key = m[1].trim();
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (!val || /^(n\/a|none|null)$/i.test(val)) continue;
    if (key === 'bpm' || key === 'duration') {
      const num = parseFloat(val);
      if (Number.isFinite(num)) out[key] = num;
    } else if (['caption', 'keyscale', 'timesignature', 'language'].includes(key)) {
      out[key] = val;
    }
  }
  return out;
}

function formatDitConditions({ caption, lyrics, duration, bpm, timesignature, keyscale, language }) {
  const metaVal = (v) => (v == null || v === '' || v === 'N/A' ? 'N/A' : String(v).trim());
  const ts = metaVal(timesignature).replace(/time signature/i, '').trim() || 'N/A';
  const metas =
    `- bpm: ${metaVal(bpm)}\n- timesignature: ${ts}\n- keyscale: ${metaVal(keyscale)}\n` +
    `- duration: ${Math.ceil(duration)} seconds\n`;
  const promptText =
    `# Instruction\nGenerate audio semantic tokens based on the given conditions:\n\n` +
    `# Caption\n${caption}\n\n# Metas\n${metas}<|endoftext|>\n`;
  const hasWords = !isInstrumental(lyrics);
  const lang = !hasWords
    ? 'zxx'
    : language && !/^(unknown|und|zxx|none|null|n\/a)$/i.test(language)
      ? language.split(',')[0].trim()
      : 'en';
  const lyricBody = hasWords ? lyrics.trim() : '[Instrumental]';
  return { promptText, lyricText: `# Languages\n${lang}\n\n# Lyric\n${lyricBody}<|endoftext|>\n` };
}

async function release() {
  if (M && loaded) {
    try {
      await M._lm_free();
    } catch {
      /* already gone */
    }
  }
  loaded = null;
}

// One load at a time: a song asked for while the model is still loading waits for that load
let loading = Promise.resolve();
function ensureLoaded(lmFile, loopDepth, nCtx) {
  const next = loading.then(() => load(lmFile, loopDepth, nCtx));
  loading = next.catch(() => {});
  return next;
}

async function load(lmFile, loopDepth, nCtx) {
  if (loaded && loaded.file === lmFile && loaded.loopDepth === loopDepth && loaded.nCtx >= nCtx) return loaded.info;
  await release();
  if (!M) {
    M = await createAceLm({
      locateFile: (p) => new URL(`../wasm/${p}?v=${VERSION}`, import.meta.url).href,
      print: (s) => self.postMessage({ type: 'log', text: s }),
      printErr: (s) => self.postMessage({ type: 'log', text: s }),
    });
    M.FS.mkdir('/models');
  }
  try {
    M.FS.unmount('/models');
  } catch {
    /* nothing mounted */
  }
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('ace-music-v1-flash');
  const file = await (await dir.getFileHandle(lmFile)).getFile();
  M.FS.mount(M.WORKERFS, { files: [file] }, '/models');
  const pathPtr = allocStr(`/models/${lmFile}`);
  const res = await M._lm_init(BigInt(pathPtr), nCtx, loopDepth);
  M._free(pathPtr);
  const info = JSON.parse(readStr(res));
  if (!info.ok) throw new Error(info.error || 'LM init failed');
  loaded = { file: lmFile, loopDepth, nCtx, info };
  return info;
}

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (msg.type === 'cancel') {
    cancelled = true;
    return;
  }
  if (msg.type === 'release') {
    await release();
    self.postMessage({ type: 'released' });
    return;
  }
  if (msg.type === 'warm') {
    try {
      await ensureLoaded(msg.lmFile, msg.loopDepth || 2, 8192);
    } catch {
      /* the song itself will report it */
    }
    return;
  }
  if (msg.type !== 'run') return;
  cancelled = false;
  try {
    const { caption, lyrics, duration, seed, loopDepth, lmFile, mobileMode } = msg;
    self.postMessage({ type: 'status', phase: 'lm_load' });
    // A context big enough for the longest song, so the model can stay loaded between songs
    const nCtx = mobileMode ? Math.min(2048, Math.max(1408, Math.ceil(duration * 25) + 640)) : 8192;
    const depth = mobileMode ? 1 : loopDepth || 2;
    const info = await ensureLoaded(lmFile, depth, nCtx);
    firstMusic = info.first_music;

    const tokenize = (text) => {
      const p = allocStr(text);
      const r = M._lm_tokenize(BigInt(p));
      M._free(p);
      return JSON.parse(readStr(r));
    };
    const sampleStage = async (req) => {
      const p = allocStr(JSON.stringify(req));
      const r = await M._lm_sample_stage(BigInt(p));
      M._free(p);
      const res = JSON.parse(readStr(r));
      if (!res.ok) throw new Error(res.error || 'LM sample failed');
      return res;
    };
    const stops = [info.eos, info.im_end].filter((x) => x >= 0);

    // 1. The plan: tempo, key, structure
    self.postMessage({ type: 'status', phase: 'lm_plan' });
    const chatPrompt = buildChatPrompt(buildUserPrompt(caption, lyrics));
    const planRes = await sampleStage({
      ids: tokenize(chatPrompt + '<think>\n'),
      seed,
      limit: 512,
      temperature: 1.0,
      top_k: 30,
      top_p: 0.9,
      penalty: 1.0,
      window: 0,
      allow_first: -1,
      allow_last: -1,
      block_first: info.first_music,
      block_last: info.last_music,
      stops: info.think_end >= 0 ? [...stops, info.think_end] : stops,
      stop_text: '</think>',
      is_music: false,
    });
    if (cancelled) throw new Error('Cancelled');

    let planText = '<think>\n' + planRes.text;
    if (!planText.includes('</think>')) planText += '\n</think>';
    const parsed = parsePlanYaml(planText);
    const targetDuration = Math.max(15, Math.min(180, Number(duration) || parsed.duration || 30));
    const pinnedPlan = /^duration:/m.test(planText)
      ? planText.replace(/^duration:.*$/m, `duration: ${Math.round(targetDuration)}`)
      : planText.replace('</think>', `duration: ${Math.round(targetDuration)}\n</think>`);
    const meta = {
      caption: parsed.caption || caption.trim(),
      bpm: parsed.bpm || null,
      keyscale: parsed.keyscale || null,
      timesignature: parsed.timesignature || '4',
      language: parsed.language || null,
      duration: targetDuration,
    };

    // 2. What the audio model reads, sent now so it can get ready while the music is written
    const { promptText, lyricText } = formatDitConditions({ ...meta, lyrics });
    const promptIds = new Int32Array(tokenize(promptText));
    const lyricIds = new Int32Array(tokenize(lyricText));
    const tokenBudget = Math.floor(targetDuration * 25);
    self.postMessage({ type: 'cond', meta, promptIds, lyricIds, total: tokenBudget }, [promptIds.buffer, lyricIds.buffer]);

    // 3. The music tokens, 25 a second, streamed out as they are written
    self.postMessage({ type: 'status', phase: 'lm_music' });
    const t0 = performance.now();
    const musicRes = await sampleStage({
      ids: tokenize(chatPrompt + pinnedPlan + '\n'),
      seed: seed + 1,
      limit: tokenBudget,
      temperature: 1.0,
      top_k: 100,
      top_p: 0.95,
      penalty: 1.2,
      window: 50,
      allow_first: info.first_music,
      allow_last: info.last_music,
      block_first: -1,
      block_last: -1,
      stops,
      stop_text: '',
      is_music: true,
    });
    if (cancelled) throw new Error('Cancelled');
    self.postMessage({ type: 'done', count: musicRes.ids.length, lmSeconds: (performance.now() - t0) / 1000 });
  } catch (err) {
    self.postMessage({ type: 'error', error: String(err?.message || err) });
  }
};
