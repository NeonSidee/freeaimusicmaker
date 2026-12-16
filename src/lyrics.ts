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
// Scripts written without spaces between words
const UNSPACED = /[぀-ヿ㐀-鿿豈-﫿฀-๿]/g;

/** Roughly how many seconds these lyrics take to sing at an ordinary pace. */
export function singingSeconds(text: string): number {
  const lines = tidyLyrics(text).split("\n").filter((line) => line.trim() !== "");
  const sung = lines.filter((line) => !isTag(line));
  if (sung.length === 0) return 0;
  let words = 0;
  for (const line of sung) {
    const unspaced = line.match(UNSPACED)?.length ?? 0;
    words += unspaced / 2 + (line.replace(UNSPACED, " ").match(/[\p{L}\p{N}']+/gu)?.length ?? 0);
  }
  const sections = Math.max(1, lines.length - sung.length);
  // About 2.6 words a second while singing, a breath after each line, and a
  // little music around each section
  return words / 2.6 + sung.length * 0.5 + sections * 2 + 4;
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
