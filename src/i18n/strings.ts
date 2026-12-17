// All languages of the page. English is in en.ts; each other language has a
// file in langs/ with its translations in the same order as en.ts.
import { EN, EN_PATTERNS } from "./en.ts";
import * as es from "./langs/es.ts";
import * as pt from "./langs/pt.ts";
import * as fr from "./langs/fr.ts";
import * as de from "./langs/de.ts";
import * as it from "./langs/it.ts";
import * as nl from "./langs/nl.ts";
import * as pl from "./langs/pl.ts";
import * as tr from "./langs/tr.ts";
import * as ru from "./langs/ru.ts";
import * as ja from "./langs/ja.ts";
import * as ko from "./langs/ko.ts";
import * as zh from "./langs/zh.ts";
import * as id from "./langs/id.ts";
import * as hi from "./langs/hi.ts";
import * as uk from "./langs/uk.ts";
import * as lt from "./langs/lt.ts";
import * as lv from "./langs/lv.ts";
import * as et from "./langs/et.ts";
import * as sv_ from "./langs/sv.ts";
import * as da_ from "./langs/da.ts";
import * as no_ from "./langs/no.ts";
import * as fi_ from "./langs/fi.ts";
import * as cs_ from "./langs/cs.ts";
import * as sk_ from "./langs/sk.ts";
import * as hu_ from "./langs/hu.ts";
import * as ro_ from "./langs/ro.ts";
import * as bg_ from "./langs/bg.ts";
import * as el_ from "./langs/el.ts";
import * as hr_ from "./langs/hr.ts";
import * as sl_ from "./langs/sl.ts";

const ALL = { es, pt, fr, de, it, nl, pl, tr, ru, ja, ko, zh, id, hi, uk, lt, lv, et, sv: sv_, da: da_, no: no_, fi: fi_, cs: cs_, sk: sk_, hu: hu_, ro: ro_, bg: bg_, el: el_, hr: hr_, sl: sl_ };
export const LANGS = Object.keys(ALL) as (keyof typeof ALL)[];
export type Lang = (typeof LANGS)[number];

// A file with a missing or extra line would put every later text in the wrong place
for (const [lang, file] of Object.entries(ALL)) {
  if (file.strings.length !== EN.length || file.patterns.length !== EN_PATTERNS.length) {
    throw new Error(`i18n: ${lang} has ${file.strings.length}/${EN.length} texts and ${file.patterns.length}/${EN_PATTERNS.length} patterns`);
  }
}

/** Rows of [English, ...each language in LANGS order]. */
export const STRINGS: string[][] = EN.map((en, i) => [en, ...LANGS.map((l) => ALL[l].strings[i]!)]);
export const PATTERNS: [RegExp, ...string[]][] = EN_PATTERNS.map((re, i) => [re, ...LANGS.map((l) => ALL[l].patterns[i]!)]);
