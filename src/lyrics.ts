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
  // Tested on 50 songs: lines went missing well into the plain estimate, so it
  // carries a fifth more room.
  return (total + (sections - 1) * 3 + 8) * 1.2;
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

// ---------- words as they are sung ----------

/** A word the listening model heard, with its time in the song (seconds). */
export interface HeardWord {
  readonly t: string;
  readonly s: number;
  readonly e: number;
}

/** Stretches of the song where someone is singing: [start, end] in seconds. */
export type Voiced = readonly (readonly [number, number])[];

/** A lyric word with the time it is sung; no time when it seems to be skipped. */
export interface TimedWord {
  readonly text: string;
  s?: number;
  e?: number;
  /** Actually heard in the song; otherwise its time is only a guess */
  heard?: boolean;
}

export interface TimedLine {
  /** A section name like "Chorus", shown as a small label. */
  readonly tag?: string;
  readonly words: TimedWord[];
}

const plain = (word: string) => word.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/['\u2019]/g, "").replace(/[^\p{L}\p{N}]/gu, "");

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 9;
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

/** Close enough to be the same sung word ("sittin" for "sitting"). */
function sameWord(a: string, b: string): boolean {
  if (a === b) return a !== "";
  if (a.length < 4 || b.length < 4) return false;
  return editDistance(a, b) <= (Math.min(a.length, b.length) >= 7 ? 2 : 1);
}

/**
 * Times for every lyric word. Words the model heard anchor the lyrics in order;
 * words between anchors are spread over the time between them, by length. Where
 * there is no room for them (anchors almost back to back), they were not sung.
 */
/**
 * The stretches of singing that carry the lyrics: those where at least one
 * lyric word was actually heard. A voice with none of the words in it is
 * humming, ad-libs or chopped-up vocals, not a line of the song.
 */
export function lyricParts(lyrics: string, heard: readonly HeardWord[], songSeconds: number, voiced?: Voiced): Voiced {
  if (!voiced || voiced.length === 0) return [];
  const all = alignPlain(lyrics, heard, songSeconds).flatMap((line) => line.words);
  const times = all.filter((w) => w.heard).map((w) => w.s!);
  // Lyric words still to come after the last one heard: the listening model
  // lost its place, so later singing is taken to be those words
  let lastHeard = -1;
  all.forEach((w, i) => {
    if (w.heard) lastHeard = i;
  });
  const unheardTail = lastHeard >= 0 && all.length - 1 - lastHeard >= 3;
  const lastTime = times.length > 0 ? Math.max(...times) : 0;
  const withWords = voiced.filter(([s, e]) => times.some((t) => t >= s - 0.4 && t <= e + 0.4) || (unheardTail && s >= lastTime - 0.4));
  return withWords.length > 0 ? withWords : voiced;
}

/**
 * Heard words whose times can be trusted. The listening model sometimes loses
 * its place and stamps a run of words with one and the same time, or with a
 * time at or past the end of the song; those are left out.
 */
function soundTimes(heard: readonly HeardWord[], songSeconds: number): HeardWord[] {
  return heard.filter((h, i) => {
    if (songSeconds > 0 && h.s >= songSeconds - 0.05) return false;
    let run = 1;
    for (let k = i - 1; k >= 0 && heard[k]!.s === h.s; k--) run++;
    for (let k = i + 1; k < heard.length && heard[k]!.s === h.s; k++) run++;
    return run < 3;
  });
}

export function alignWords(lyrics: string, heard: readonly HeardWord[], songSeconds: number, allVoiced?: Voiced): TimedLine[] {
  const voiced = lyricParts(lyrics, heard, songSeconds, allVoiced);
  if (voiced.length === 0) return alignPlain(lyrics, heard, songSeconds);
  // Words can only be sung while someone is singing. The guessing for words
  // nobody heard is done on a clock that only runs during singing, then put
  // back on the song's clock; words that were heard keep their own times.
  const toSung = (t: number) => {
    let sung = 0;
    for (const [s, e] of voiced) {
      if (t <= s) break;
      sung += Math.min(t, e) - s;
    }
    return sung;
  };
  const toSong = (sung: number) => {
    let left = sung;
    for (const [s, e] of voiced) {
      if (left <= e - s) return s + Math.max(0, left);
      left -= e - s;
    }
    return voiced[voiced.length - 1]![1];
  };
  // The model heard words but lost track of when: they were sung, so they get the singing that is left
  const good = soundTimes(heard, songSeconds);
  const lost = heard.length - good.length >= 3;
  const lines = alignPlain(lyrics, good.map((h) => ({ t: h.t, s: toSung(h.s), e: Math.max(toSung(h.e), toSung(h.s) + 0.05) })), toSung(songSeconds), lost);
  const exact = alignPlain(lyrics, heard, songSeconds);
  lines.forEach((line, l) =>
    line.words.forEach((word, w) => {
      const real = exact[l]!.words[w]!;
      if (word.heard && real.heard) {
        word.s = real.s;
        word.e = real.e;
      } else if (word.s !== undefined && word.e !== undefined) {
        word.s = toSong(word.s);
        word.e = Math.max(word.s + 0.1, toSong(word.e));
      }
    }),
  );
  return lines;
}

function alignPlain(lyrics: string, heard: readonly HeardWord[], songSeconds: number, fullTail = false): TimedLine[] {
  const lines: TimedLine[] = [];
  for (const raw of tidyLyrics(lyrics).split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    if (isTag(line)) {
      lines.push({ tag: line.slice(1, -1), words: [] });
      continue;
    }
    lines.push({ words: line.split(/\s+/).map((text) => ({ text })) });
  }
  const flat = lines.flatMap((line, l) => line.words.map((word) => ({ word, line: l, key: plain(word.text) })));
  const ears = soundTimes(heard, songSeconds).map((h) => ({ ...h, key: plain(h.t) })).filter((h) => h.key !== "" && h.e >= h.s);
  if (flat.length === 0 || ears.length === 0) return lines;

  // Longest common run, in order
  const n = flat.length, m = ears.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i]![j] = sameWord(flat[i]!.key, ears[j]!.key) ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const anchor: (HeardWord | undefined)[] = new Array(n).fill(undefined);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (sameWord(flat[i]!.key, ears[j]!.key) && dp[i]![j] === dp[i + 1]![j + 1]! + 1) {
      anchor[i] = ears[j];
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  const anchored = anchor.flatMap((a, i) => (a ? [i] : []));
  if (anchored.length === 0) return lines;
  for (const i of anchored) {
    const { s, e } = anchor[i]!;
    // The listening model tends to start a word early when there was music
    // before it, stretching the word back over the gap. Its end is reliable,
    // so a word is never longer than it takes to sing.
    const longest = Math.min(1.6, 0.3 + 0.09 * flat[i]!.key.length);
    flat[i]!.word.s = Math.max(s, e - longest);
    flat[i]!.word.e = Math.max(e, flat[i]!.word.s! + 0.12);
    flat[i]!.word.heard = true;
  }

  const STEP = 0.4; // a usual sung word, for words next to an anchor
  const MIN = 0.12; // less than this per word: they were not sung
  const weight = (i: number) => Math.max(2, flat[i]!.key.length);
  /** Spread words from..to (inclusive) over start..end; leave them untimed if it can't fit. */
  const spread = (from: number, to: number, start: number, end: number) => {
    if (to < from) return;
    const count = to - from + 1;
    if (end - start < count * MIN) return;
    let total = 0;
    for (let i = from; i <= to; i++) total += weight(i);
    let at = start;
    for (let i = from; i <= to; i++) {
      const length = ((end - start) * weight(i)) / total;
      flat[i]!.word.s = at;
      flat[i]!.word.e = at + length;
      at += length;
    }
  };
  /** Whole lines nobody was heard in: each gets an equal share of the time, sung at an easy pace from its start. */
  const spreadLines = (from: number, to: number, start: number, end: number) => {
    if (to < from) return;
    const groups: [number, number][] = [];
    for (let i = from; i <= to; i++) {
      const g = groups[groups.length - 1];
      if (g && flat[g[1]]!.line === flat[i]!.line) g[1] = i;
      else groups.push([i, i]);
    }
    const slot = (end - start) / groups.length;
    groups.forEach(([a, b], k) => {
      // Late in its slot: a line follows a pause more often than it precedes one
      const length = Math.min(slot, (b - a + 1) * STEP * 1.2);
      const at = start + (k + 1) * slot - length;
      spread(a, b, at, at + length);
    });
  };
  /** Words leading up to an anchor in its own line, sung just before it. */
  const before = (from: number, to: number, end: number, floor: number) => {
    const count = to - from + 1;
    if (count <= 0) return end;
    const start = Math.max(floor, end - count * STEP);
    spread(from, to, start, end);
    return start;
  };
  /** Words after an anchor in its own line, sung just after it. */
  const after = (from: number, to: number, start: number, ceiling: number) => {
    const count = to - from + 1;
    if (count <= 0) return start;
    const end = Math.min(ceiling, start + count * STEP);
    spread(from, to, start, end);
    return end;
  };

  // Before the first anchor: its own line just before it, earlier lines before that
  const first = anchored[0]!;
  let lineStart = first;
  while (lineStart > 0 && flat[lineStart - 1]!.line === flat[first]!.line) lineStart--;
  const head = before(lineStart, first - 1, flat[first]!.word.s!, 0);
  if (lineStart > 0) spreadLines(0, lineStart - 1, Math.max(0, head - lineStart * 0.5), head);

  // Between anchors
  for (let k = 0; k + 1 < anchored.length; k++) {
    const a = anchored[k]!, b = anchored[k + 1]!;
    if (b === a + 1) continue;
    const start = flat[a]!.word.e!, end = Math.max(start, flat[b]!.word.s!);
    if (flat[a]!.line === flat[b]!.line) {
      spread(a + 1, b - 1, start, end);
      continue;
    }
    let tailEnd = a + 1;
    while (tailEnd < b && flat[tailEnd]!.line === flat[a]!.line) tailEnd++;
    let headStart = b;
    while (headStart > tailEnd && flat[headStart - 1]!.line === flat[b]!.line) headStart--;
    const x = after(a + 1, tailEnd - 1, start, end);
    const y = before(headStart, b - 1, end, x);
    spreadLines(tailEnd, headStart - 1, x, y);
  }

  // After the last anchor: the rest of its line, then later lines
  const last = anchored[anchored.length - 1]!;
  let lineEnd = last;
  while (lineEnd + 1 < n && flat[lineEnd + 1]!.line === flat[last]!.line) lineEnd++;
  const end = Math.max(flat[last]!.word.e!, songSeconds);
  const tail = after(last + 1, lineEnd, flat[last]!.word.e!, end);
  // Usually the rest is sung briskly right after. But when the words were heard and
  // only their times were lost, they fill the singing that is left.
  if (lineEnd + 1 < n) spreadLines(lineEnd + 1, n - 1, tail, fullTail ? end : Math.min(end, tail + (n - 1 - lineEnd) * 0.5));
  return lines;
}

// ---------- which language the words are in ----------

// Short, very common words, for languages written in the Latin alphabet
const COMMON: Record<string, string> = {
  en: "the and you i to of my in me is it that on your we for be with all this what so don't i'm can't",
  es: "el la los las que de y en un una mi tu yo es por con no se me te lo pero como más corazón hola qué estás amor quiero",
  pt: "o os as que de e em um uma eu você meu não se com por para mais é minha coração",
  fr: "le la les et de des un une je tu il est dans pour pas que qui mon ma moi toi avec sur",
  de: "der die das und ich du nicht ist ein eine mit mich dich mein auf für zu sie wir es hallo liebe herz",
  it: "il lo la gli le e di che un una io tu non mi ti per con sono è mio cuore",
  nl: "de het een en ik jij je niet is van dat met mijn op voor wij zijn maar",
  pl: "i w się nie na że to jest jak ja ty mnie z do co mój tak ale cześć kocham serce",
  lt: "ir aš tu ne kad su į man tave mano jis ji tai kaip labas ka ką kas darai myliu širdis kodėl gerai viskas mes jūs labai dar",
  tr: "ve bir bu ben sen ne için çok da de gibi beni seni ama",
  id: "dan yang aku kamu di ini itu tidak ke dengan cinta untuk akan",
  vi: "và em anh là có không của tôi một những người yêu",
  sv: "och jag du det är att en som inte på min med för vi",
  no: "og jeg du det er at en som ikke på min med for vi meg deg",
  da: "og jeg du det er at en som ikke på min med for vi mig dig",
  fi: "ja minä sinä on ei se että kun niin mutta olen sinun",
  ro: "și eu tu nu de la în cu mai pe ce o un te mă",
  cs: "a je se na že to v já ty ne jsem s do mě tě",
  hu: "a az és én te nem hogy egy is van meg de",
  tl: "ang ng sa at ko mo ako ikaw na hindi mga ka siya",
};
// Letters that only some of them use
const LETTERS: [RegExp, string][] = [
  [/[ñ¿¡]/g, "es"], [/[ãõ]/g, "pt"], [/[ß]/g, "de"], [/[ąęłśźżńć]/g, "pl"], [/[ėįųū]/g, "lt"],
  [/[ığş]/g, "tr"], [/[ășțâ]/g, "ro"], [/[őű]/g, "hu"], [/[řěů]/g, "cs"], [/[đơư]/g, "vi"], [/[øæ]/g, "no"],
];
const COMMON_SETS = Object.entries(COMMON).map(([code, words]) => [code, new Set(words.split(" "))] as const);

/** The language the lyrics are written in, or undefined when it can't be told. */
export function detectLanguage(text: string): string | undefined {
  const byScript = languagesForScript(text);
  if (byScript.length > 0) return byScript[0];
  const sung = tidyLyrics(text).split("\n").filter((line) => line.trim() && !isTag(line)).join(" ").toLowerCase().replace(/\u2019/g, "'");
  const words = sung.match(/[\p{L}']+/gu) ?? [];
  if (words.length === 0) return undefined;
  const score = new Map<string, number>();
  for (const [code, set] of COMMON_SETS) score.set(code, words.filter((w) => set.has(w)).length);
  for (const [pattern, code] of LETTERS) score.set(code, (score.get(code) ?? 0) + (sung.match(pattern)?.length ?? 0) * 2);
  const ranked = [...score].sort((a, b) => b[1] - a[1]);
  const [best, second] = ranked;
  // Short lyrics are judged on fewer clues; longer ones need two
  const needed = words.length < 6 ? 1 : 2;
  if (!best || best[1] < needed || best[1] === second?.[1]) return undefined;
  return best[0];
}
