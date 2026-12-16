// Puts the page into the language of its address (/es/, /pt/, /fr/, /de/).
// The pages are translated when they are built (see scripts/i18n.mjs); this
// does the same for text the script adds while someone uses the page.
import { LANGS, PATTERNS, STRINGS, type Lang } from "./strings";

// The folder in the address decides the language (/es/, /zh/…)
const lang = location.pathname.split("/")[1] as Lang;
const column = LANGS.indexOf(lang) + 1;

// What people wrote themselves (song titles, lyrics, sound descriptions) stays as it is
const OWN_TEXT = ".title-text, .meta, .words-sheet, .ticker, textarea, input, [data-own]";
const ATTRS = ["placeholder", "title", "aria-label", "alt"] as const;

const exact = new Map<string, string>();
if (column > 0) for (const row of STRINGS) if (row[column] !== row[0]) exact.set(row[0], row[column]!);

export function tr(text: string): string {
  if (column <= 0) return text;
  // Notes made of several lines are translated line by line
  if (text.includes("\n") && text.trim().includes("\n")) return text.split("\n").map(tr).join("\n");
  const trimmed = text.trim();
  if (!trimmed) return text;
  let out = exact.get(trimmed);
  if (out === undefined) {
    for (const row of PATTERNS) {
      const match = row[0].exec(trimmed);
      if (!match) continue;
      out = (row[column] as string)
        .replace(/\{(\d)\}/g, (_: string, n: string) => tr(match[Number(n)] ?? ""))
        .replace(/\$(\d)/g, (_: string, n: string) => match[Number(n)] ?? "");
      break;
    }
  }
  if (out === undefined) return text;
  const lead = text.slice(0, text.indexOf(trimmed));
  const tail = text.slice(text.indexOf(trimmed) + trimmed.length);
  return lead + out + tail;
}

function own(node: Node): boolean {
  const el = node instanceof Element ? node : node.parentElement;
  return !!el?.closest(OWN_TEXT);
}

function translateNode(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) {
    if (own(root)) return;
    const next = tr(root.nodeValue ?? "");
    if (next !== root.nodeValue) root.nodeValue = next;
    return;
  }
  if (!(root instanceof Element) || root.closest("script, style")) return;
  translateAttrs(root);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Element) translateAttrs(node);
    else if (!own(node)) {
      const next = tr(node.nodeValue ?? "");
      if (next !== node.nodeValue) node.nodeValue = next;
    }
  }
}

function translateAttrs(el: Element) {
  for (const name of ATTRS) {
    const value = el.getAttribute(name);
    if (!value) continue;
    // A text box's hint is ours; what is typed in it is not
    const next = tr(value);
    if (next !== value) el.setAttribute(name, next);
  }
}

export function startTranslating() {
  if (column <= 0) return;
  translateNode(document.body);
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "characterData") translateNode(record.target);
      else if (record.type === "attributes") translateAttrs(record.target as Element);
      else record.addedNodes.forEach(translateNode);
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: [...ATTRS] });
}
