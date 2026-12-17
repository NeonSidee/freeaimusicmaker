// Writes the translated copies of the main page (/es/, /pt/, /fr/, /de/) from
// index.html and src/i18n/strings.ts, before every build. Also writes sitemap.xml.
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { LANGS, STRINGS } from "../src/i18n/strings.ts";

const SITE = "https://freeaimusicmaker.com";
const BRAND = "Free AI Music Maker";
const NAMES: Record<string, string> = {
  en: "English", es: "Español", pt: "Português", fr: "Français", de: "Deutsch", it: "Italiano", nl: "Nederlands", pl: "Polski",
  tr: "Türkçe", ru: "Русский", ja: "日本語", ko: "한국어", zh: "简体中文", id: "Bahasa Indonesia", hi: "हिन्दी",
  uk: "Українська", lt: "Lietuvių", lv: "Latviešu", et: "Eesti",
  sv: "Svenska", da: "Dansk", no: "Norsk", fi: "Suomi", cs: "Čeština", sk: "Slovenčina", hu: "Magyar", ro: "Română",
  bg: "Български", el: "Ελληνικά", hr: "Hrvatski", sl: "Slovenščina",
};
const OG_LOCALE: Record<string, string> = {
  en: "en_GB", es: "es_ES", pt: "pt_BR", fr: "fr_FR", de: "de_DE", it: "it_IT", nl: "nl_NL", pl: "pl_PL",
  tr: "tr_TR", ru: "ru_RU", ja: "ja_JP", ko: "ko_KR", zh: "zh_CN", id: "id_ID", hi: "hi_IN",
  uk: "uk_UA", lt: "lt_LT", lv: "lv_LV", et: "et_EE",
  sv: "sv_SE", da: "da_DK", no: "nb_NO", fi: "fi_FI", cs: "cs_CZ", sk: "sk_SK", hu: "hu_HU", ro: "ro_RO", bg: "bg_BG", el: "el_GR", hr: "hr_HR", sl: "sl_SI",
};
// The language code Google and browsers expect, where it differs from the folder name
const CODE: Record<string, string> = { zh: "zh-Hans" };
const code = (l: string) => CODE[l] ?? l;

const decode = (s: string) =>
  s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&#10;/g, "\n").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const encodeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const encodeAttr = (s: string) => encodeText(s).replace(/"/g, "&quot;").replace(/\n/g, "&#10;");

let source = readFileSync("index.html", "utf8");

// Every language version points at all the others
const alternates = [
  `<link rel="alternate" hreflang="en" href="${SITE}/" />`,
  ...LANGS.map((l) => `<link rel="alternate" hreflang="${code(l)}" href="${SITE}/${l}/" />`),
  `<link rel="alternate" hreflang="x-default" href="${SITE}/" />`,
].join("\n    ");
const LABEL: Record<string, string> = {
  en: "Language", es: "Idioma", pt: "Idioma", fr: "Langue", de: "Sprache", it: "Lingua", nl: "Taal", pl: "Język",
  tr: "Dil", ru: "Язык", ja: "言語", ko: "언어", zh: "语言", id: "Bahasa", hi: "भाषा",
  uk: "Мова", lt: "Kalba", lv: "Valoda", et: "Keel",
  sv: "Språk", da: "Sprog", no: "Språk", fi: "Kieli", cs: "Jazyk", sk: "Jazyk", hu: "Nyelv", ro: "Limbă", bg: "Език", el: "Γλώσσα", hr: "Jezik", sl: "Jezik",
};
const GLOBE = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M2.75 12h18.5M12 2.75c2.6 2.6 3.9 5.7 3.9 9.25S14.6 18.65 12 21.25M12 2.75C9.4 5.35 8.1 8.45 8.1 12s1.3 6.65 3.9 9.25" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`;
// Order shown to people: European languages together, then the rest
const ORDER = ["en", "es", "pt", "fr", "de", "it", "nl", "sv", "da", "no", "fi", "pl", "cs", "sk", "hu", "ro", "bg", "el", "hr", "sl", "uk", "lt", "lv", "et", "ru", "tr", "ja", "ko", "zh", "id", "hi"];
const shown = [...ORDER.filter((l) => l === "en" || LANGS.includes(l as never)), ...LANGS.filter((l) => !ORDER.includes(l))];
// A small menu in the header; the links stay plain links in the page, so search engines still find every version
const switcher = (current: string) =>
  `<details class="lang-menu" data-own><summary class="icon-btn" aria-label="${LABEL[current] ?? "Language"}: ${NAMES[current]}" title="${LABEL[current] ?? "Language"}">${GLOBE}<span class="lang-code">${current === "zh" ? "中文" : current.toUpperCase()}</span></summary><ul>${shown
    .map((l) => `<li>${l === current ? `<span aria-current="page">${NAMES[l]}</span>` : `<a href="/${l === "en" ? "" : `${l}/`}" hreflang="${code(l)}" lang="${code(l)}" data-lang="${l}">${NAMES[l]}</a>`}</li>`)
    .join("")}</ul></details>`;
// Plain links to every version at the foot of the page, kept quiet
const footerLinks = (current: string) =>
  `<p class="langs" data-own>${shown
    .map((l) => (l === current ? `<span aria-current="page">${NAMES[l]}</span>` : `<a href="/${l === "en" ? "" : `${l}/`}" hreflang="${code(l)}" lang="${code(l)}" data-lang="${l}">${NAMES[l]}</a>`))
    .join(" ")}</p>`;
// Runs before anything is drawn: a first visit to the English page goes to the
// visitor's own language; a language picked in the menu is remembered
const detect = `<script>(function(){try{var L=${JSON.stringify(["en", ...LANGS])},p=location.pathname.split("/")[1],cur=L.indexOf(p)>0?p:"en",want=localStorage.getItem("songgen:lang");if(!want&&cur==="en"){var n=navigator.languages||[navigator.language||"en"];for(var i=0;i<n.length;i++){var c=String(n[i]).toLowerCase().split("-")[0];if(c==="nb"||c==="nn")c="no";if(L.indexOf(c)>=0){want=c;break}}}if(want&&L.indexOf(want)>=0&&want!==cur&&["admin","how-it-works","blog"].indexOf(p)<0)location.replace((want==="en"?"/":"/"+want+"/")+location.search+location.hash)}catch(e){}})()</script>`;

function localise(html: string, lang: string, column: number): string {
  const dict = new Map<string, string>();
  if (column > 0) for (const row of STRINGS) dict.set(row[0], row[column]!);
  const t = (s: string) => dict.get(s) ?? s;

  let out = html.replace(/<!--alternates-->[\s\S]*?<!--\/alternates-->/, `<!--alternates-->\n    ${alternates}\n    <!--/alternates-->`);
  // Language names are shown in their own language: added after the text is translated
  const names = (h: string) =>
    h
      .replace(/<!--langs-->[\s\S]*?<!--\/langs-->/, `<!--langs-->${switcher(lang)}<!--/langs-->`)
      .replace(/<!--langlinks-->[\s\S]*?<!--\/langlinks-->/, `<!--langlinks-->${footerLinks(lang)}<!--/langlinks-->`);
  out = out.replace(/<!--langdetect-->[\s\S]*?<!--\/langdetect-->/, `<!--langdetect-->${detect}<!--/langdetect-->`);
  if (column === 0) return names(out);

  out = out.replace('<html lang="en">', `<html lang="${code(lang)}">`);
  const url = `${SITE}/${lang}/`;
  out = out.replace(`<link rel="canonical" href="${SITE}/" />`, `<link rel="canonical" href="${url}" />`);
  out = out.replace(`<meta property="og:url" content="${SITE}/" />`, `<meta property="og:url" content="${url}" />`);
  out = out.replace(/<meta property="og:locale" content="[^"]*" \/>/, `<meta property="og:locale" content="${OG_LOCALE[lang]}" />`);
  out = out.replace(/"inLanguage": "en"/g, `"inLanguage": "${code(lang)}"`);

  // Text between tags, in the body and the title
  out = out.replace(/<title>([^<]*)<\/title>/, (_, s: string) => `<title>${encodeText(t(decode(s.trim())))}</title>`);
  const bodyAt = out.indexOf("<body");
  let head = out.slice(0, bodyAt);
  let body = out.slice(bodyAt);
  body = body.replace(/>([^<>]+)</g, (whole, s: string) => {
    const text = decode(s).replace(/\s+/g, " ").trim();
    if (!text || !dict.has(text)) return whole;
    const lead = s.match(/^\s*/)![0];
    const tail = s.match(/\s*$/)![0];
    return `>${lead}${encodeText(t(text))}${tail}<`;
  });
  // Hints and labels
  const attr = (h: string) =>
    h.replace(/\b(placeholder|title|aria-label|alt|content)="([^"]*)"/g, (whole, name: string, v: string) => {
      const text = decode(v);
      return dict.has(text) && text !== BRAND ? `${name}="${encodeAttr(t(text))}"` : whole;
    });
  head = attr(head);
  body = attr(body);
  // Structured data (questions and answers, names)
  head = head.replace(/"(name|text|description)": "([^"]*)"/g, (whole, key: string, v: string) =>
    dict.has(v) && v !== BRAND ? `"${key}": ${JSON.stringify(t(v))}` : whole,
  );
  return names(head + body);
}

writeFileSync("index.html", localise(source, "en", 0));
source = readFileSync("index.html", "utf8");
LANGS.forEach((lang, i) => {
  mkdirSync(lang, { recursive: true });
  writeFileSync(`${lang}/index.html`, localise(source, lang, i + 1));
});

// Sitemap with every language version
// The day the page text last really changed, so search engines can trust the date
let today = new Date().toISOString().slice(0, 10);
try {
  const day = execSync("git log -1 --format=%cs -- index.html src/i18n", { encoding: "utf8" }).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(day)) today = day;
} catch {
  /* no history here: today it is */
}
const links = `\n    <xhtml:link rel="alternate" hreflang="en" href="${SITE}/"/>${LANGS.map((l) => `\n    <xhtml:link rel="alternate" hreflang="${code(l)}" href="${SITE}/${l}/"/>`).join("")}\n    <xhtml:link rel="alternate" hreflang="x-default" href="${SITE}/"/>`;
const pages = ["", ...LANGS.map((l) => `${l}/`)];
const extra = ["how-it-works/", "blog/free-ai-music-no-signup/"];
writeFileSync(
  "public/sitemap.xml",
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${pages.map((p) => `  <url>\n    <loc>${SITE}/${p}</loc>\n    <lastmod>${today}</lastmod>${links}\n  </url>`).join("\n")}
${extra.map((p) => `  <url>\n    <loc>${SITE}/${p}</loc>\n    <lastmod>${today}</lastmod>\n  </url>`).join("\n")}
</urlset>
`,
);
console.log(`i18n: wrote ${LANGS.join(", ")} and sitemap.xml`);
