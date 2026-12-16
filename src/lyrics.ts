// Everything the page knows about lyrics before the AI sees them: tidying
// them up, guessing how long they take to sing, and spotting their language.

const SURE = "intro|verse|pre[- ]?chorus|chorus|bridge|outro";
const MAYBE = "hook|refrain|interlude|instrumental|solo|drop|break";
/** A section name alone on a line: "Verse 2". */
const BARE = new RegExp(`^(${SURE})(\\s*\\d+)?$`, "i");
/** A section name marked as a heading: "Hook:", "(Chorus)", "**Bridge**". */
const DRESSED = new RegExp(`^(${SURE}|${MAYBE})(\\s*\\d+)?$`, "i");

/**
 * The lyrics as the music AI likes them: section names in [brackets] on their
 * own line, plain quotes, no stray spaces or piles of blank lines. Small
 * things, but each one is something the AI can trip over and skip a line.
 */
export function tidyLyrics(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[​-‍﻿]/g, "")
    .split("\n")
    .map((raw) => {
      const line = raw.replace(/[ \t ]+/g, " ").trim();
      if (line === "" || /^\[.*\]$/.test(line)) return line;
      const inner = line.replace(/^[([{*#\s-]+/, "").replace(/[)\]}*\s:-]+$/, "");
      const dressed = inner.length < line.length;
      if (dressed ? DRESSED.test(inner) : BARE.test(inner)) return `[${inner}]`;
      return line;
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const isTag = (line: string) => /^\[.*\]$/.test(line.trim());

// One syllable each: kana, Chinese characters, Hangul blocks
const SYLLABLE_CHARS = /[\u3040-\u30FF\u3400-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF]/g;
const VOWEL_GROUPS = /[aeiouy\u00E0-\u00E6\u00E8-\u00EF\u00F2-\u00F6\u00F8-\u00FD\u00FF\u0101\u0105\u0113\u0117\u0119\u012B\u012F\u014D\u0153\u016B\u0173\u0430\u0435\u0451\u0438\u043E\u0443\u044B\u044D\u044E\u044F\u0456\u0457\u0454\u03B1\u03B5\u03B7\u03B9\u03BF\u03C5\u03C9]+/g;

/** Syllables in one line of lyrics: what the singer has to fit in. */
export function syllables(line: string): number {
  let count = line.match(SYLLABLE_CHARS)?.length ?? 0;
  for (const word of line.replace(SYLLABLE_CHARS, " ").toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []) {
    if (/^\d+$/.test(word)) count += word.length;
    else count += word.match(VOWEL_GROUPS)?.length ?? Math.max(1, Math.ceil(word.length / 3));
  }
  return count;
}

/**
 * The shortest song these lyrics fit in, in seconds; 0 when there is nothing
 * to sing. A sung line takes at least a phrase of music (about two bars) and
 * longer when it is wordy; each new section gets a short musical break, and
 * the song needs a little room to start and to end. Any shorter and the AI
 * has to drop or rush lines.
 */
export function singingSeconds(text: string, bpm?: number): number {
  const lines = tidyLyrics(text).split("\n").filter((line) => line.trim() !== "");
  const sung = lines.filter((line) => !isTag(line));
  if (sung.length === 0) return 0;
  const beat = 60 / (bpm !== undefined && bpm >= 40 && bpm <= 220 ? bpm : 110);
  // Seven beats: two bars with the last beat left to breathe
  const phrase = Math.min(6, Math.max(2.5, beat * 7));
  let total = 0;
  for (const line of sung) total += Math.max(phrase, syllables(line) / 3.2 + 0.8);
  const sections = Math.max(1, lines.length - sung.length);
  return total + (sections - 1) * 3 + 8;
}

const SCRIPTS: [RegExp, string[]][] = [
  [/[\u3040-\u30FF]/g, ["ja"]],
  [/[가-힯]/g, ["ko"]],
  [/[一-鿿]/g, ["zh", "yue", "ja"]],
  [/[Ѐ-ӿ]/g, ["ru", "uk"]],
  [/[؀-ۿ]/g, ["ar"]],
  [/[ऀ-ॿ]/g, ["hi"]],
  [/[฀-๿]/g, ["th"]],
  [/[Ͱ-Ͽ]/g, ["el"]],
];

/**
 * The vocal languages that fit the alphabet the lyrics are written in, best
 * guess first. Empty for the Latin alphabet, where many languages fit.
 */
export function languagesForScript(text: string): string[] {
  const sung = tidyLyrics(text).split("\n").filter((line) => !isTag(line)).join(" ");
  const letters = sung.match(/\p{L}/gu)?.length ?? 0;
  if (letters < 8) return [];
  // Kana settles Japanese even when most of the text is kanji
  if ((sung.match(/[\u3040-\u30FF]/g)?.length ?? 0) > letters * 0.15) return ["ja"];
  for (const [pattern, languages] of SCRIPTS) {
    if ((sung.match(pattern)?.length ?? 0) > letters * 0.5) return languages;
  }
  return [];
}
