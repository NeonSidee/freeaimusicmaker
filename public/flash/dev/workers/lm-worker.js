// workers/lm-worker.js: Runs ACE Music V1 Flash LM (Qwen 3.5 looped) in WASM + WebGPU.
import createAceLm from '../wasm/ace_lm.js?b=1797645061';

let cancelled = false;

globalThis.__aceCancelled = () => cancelled;
globalThis.__aceLmLoadProgress = (frac) => {
  self.postMessage({ type: 'load_progress', progress: frac });
};
globalThis.__aceLmProgress = (count, limit, isMusic) => {
  self.postMessage({ type: 'token_progress', count, limit, isMusic: !!isMusic });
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
  const cleanCaption = caption.trim();
  const normLyrics = isInstrumental(lyrics)
    ? '[Instrumental]'
    : lyrics.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).join('\n');
  return `# Caption\n${cleanCaption}\n\n# Lyric\n${normLyrics}\n`.slice(0, 4096);
}

function buildChatPrompt(userPrompt) {
  const sys = '# Instruction\nGenerate audio semantic tokens based on the given conditions:';
  return (
    `<|im_start|>system\n${sys}<|im_end|>\n` +
    `<|im_start|>user\n${userPrompt}<|im_end|>\n` +
    `<|im_start|>assistant\n`
  );
}

function parsePlanYaml(text) {
  const body = text.replace(/<\/?think>/g, '').trim();
  const out = {};
  for (const line of body.split(/\r?\n/)) {
    const m = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!m) continue;
    const key = m[1].trim();
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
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
    `- bpm: ${metaVal(bpm)}\n` +
    `- timesignature: ${ts}\n` +
    `- keyscale: ${metaVal(keyscale)}\n` +
    `- duration: ${Math.ceil(duration)} seconds\n`;

  const promptText =
    `# Instruction\nGenerate audio semantic tokens based on the given conditions:\n\n` +
    `# Caption\n${caption}\n\n` +
    `# Metas\n${metas}<|endoftext|>\n`;

  const hasWords = !isInstrumental(lyrics);
  const lang = !hasWords ? 'zxx' : (language && !/^(unknown|und|zxx|none|null|n\/a)$/i.test(language) ? language.split(',')[0].trim() : 'en');
  const lyricBody = hasWords ? lyrics.trim() : '[Instrumental]';
  const lyricText = `# Languages\n${lang}\n\n# Lyric\n${lyricBody}<|endoftext|>\n`;
  return { promptText, lyricText };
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
    const { caption, lyrics, duration, seed, loopDepth, lmFile, mobileMode } = msg;
    const modelName = lmFile || 'lm-Q4_K_M.gguf';
    self.postMessage({ type: 'status', phase: 'lm_load', message: `Loading ${modelName} onto WebGPU…` });

    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('ace-music-v1-flash');
    const fh = await dir.getFileHandle(modelName);
    const file = await fh.getFile();

    M = await createAceLm({
      locateFile: (p) => new URL(`../wasm/${p}?v=1797645061`, import.meta.url).href,
      print: (s) => self.postMessage({ type: 'log', text: s }),
      printErr: (s) => self.postMessage({ type: 'log', text: s }),
    });

    M.FS.mkdir('/models');
    M.FS.mount(M.WORKERFS, { files: [file] }, '/models');

    const modelPath = `/models/${modelName}`;
    const pathPtr = allocStr(M, modelPath);
    const nCtx = mobileMode
      ? Math.min(2048, Math.max(1408, Math.ceil(duration * 25) + 640))
      : Math.min(8192, Math.max(2048, Math.ceil(duration * 25) + 1200));
    const effLoopDepth = mobileMode ? 1 : (loopDepth || 2);
    const initResPtr = await M._lm_init(BigInt(pathPtr), nCtx, effLoopDepth);
    M._free(pathPtr);

    const info = JSON.parse(readStr(M, initResPtr));
    if (!info.ok) throw new Error(info.error || 'LM init failed');
    self.postMessage({ type: 'log', text: `[LM] Ready · devices=${info.devices} vocab=${info.n_vocab}` });

    const tokenize = (text) => {
      const p = allocStr(M, text);
      const r = M._lm_tokenize(BigInt(p));
      M._free(p);
      return JSON.parse(readStr(M, r));
    };

    const sampleStage = async (reqObj) => {
      const s = JSON.stringify(reqObj);
      const p = allocStr(M, s);
      const r = await M._lm_sample_stage(BigInt(p));
      M._free(p);
      const res = JSON.parse(readStr(M, r));
      if (!res.ok) throw new Error(res.error || 'LM sample failed');
      return res;
    };

    const stops = [info.eos, info.im_end].filter((x) => x >= 0);

    // Stage 1: Planning (<think> ... </think>)
    self.postMessage({ type: 'status', phase: 'lm_plan', message: 'Planning song arrangement (BPM, key, structure)…' });
    const userPrompt = buildUserPrompt(caption, lyrics);
    const chatPrompt = buildChatPrompt(userPrompt);
    const planPromptIds = tokenize(chatPrompt + '<think>\n');

    const planRes = await sampleStage({
      ids: planPromptIds,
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
    const parsedMeta = parsePlanYaml(planText);

    // Pin user's requested duration cleanly in the plan so LM & DiT agree
    const targetDuration = Math.max(15, Math.min(180, Number(duration) || parsedMeta.duration || 30));
    const finalCaption = parsedMeta.caption || caption.trim();

    // Rewrite duration line inside plan if needed so LM generates the requested length
    let pinnedPlan = planText;
    if (/^duration:/m.test(pinnedPlan)) {
      pinnedPlan = pinnedPlan.replace(/^duration:.*$/m, `duration: ${Math.round(targetDuration)}`);
    } else {
      pinnedPlan = pinnedPlan.replace('</think>', `duration: ${Math.round(targetDuration)}\n</think>`);
    }

    const meta = {
      caption: finalCaption,
      bpm: parsedMeta.bpm || null,
      keyscale: parsedMeta.keyscale || null,
      timesignature: parsedMeta.timesignature || '4',
      language: parsedMeta.language || null,
      duration: targetDuration,
    };
    self.postMessage({ type: 'plan_ready', meta });

    // Stage 2: Music semantic tokens (25 tokens/sec)
    const tokenBudget = Math.floor(targetDuration * 25);
    self.postMessage({
      type: 'status',
      phase: 'lm_music',
      message: `Composing music tokens (${tokenBudget} tokens for ${Math.round(targetDuration)}s)…`,
    });

    const musicPromptIds = tokenize(chatPrompt + pinnedPlan + '\n');
    const tMusic0 = performance.now();
    const musicRes = await sampleStage({
      ids: musicPromptIds,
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
    const lmSeconds = (performance.now() - tMusic0) / 1000;

    const musicTokens = new Int32Array(musicRes.ids.length);
    for (let i = 0; i < musicRes.ids.length; i++) {
      musicTokens[i] = musicRes.ids[i] - info.first_music;
    }

    // Tokenize DiT prompt + lyrics using the exact same tokenizer before freeing LM
    const actualDuration = Math.max(4, musicTokens.length / 25);
    const { promptText, lyricText } = formatDitConditions({
      caption: meta.caption,
      lyrics,
      duration: actualDuration,
      bpm: meta.bpm,
      timesignature: meta.timesignature,
      keyscale: meta.keyscale,
      language: meta.language,
    });
    const promptIds = new Int32Array(tokenize(promptText));
    const lyricIds = new Int32Array(tokenize(lyricText));

    await M._lm_free();
    self.postMessage(
      {
        type: 'done',
        meta: { ...meta, duration: actualDuration },
        lmSeconds,
        musicTokens,
        promptIds,
        lyricIds,
      },
      [musicTokens.buffer, promptIds.buffer, lyricIds.buffer]
    );
  } catch (err) {
    try { if (M) await M._lm_free(); } catch {}
    self.postMessage({ type: 'error', error: String(err?.message || err) });
  }
};
