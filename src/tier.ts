// Picks how much graphics memory the engine may hold on to.
//
// Browsers don't report graphics memory, so this reads the card's name and
// makes a cautious guess. A wrong guess is safe: if a song runs out of memory
// the engine retries lighter and the page remembers that for a week.
import type { MemoryTier } from "./protocol";

/** Rough dedicated graphics memory in GB, or undefined for shared/unknown. */
export function estimateVramGb(renderer: string): number | undefined {
  const name = renderer.replace(/\((R|TM)\)/gi, "");
  const laptop = /laptop|mobile|max-q|notebook/i.test(name);

  const workstation = /RTX\s*A(\d)000/i.exec(name);
  if (workstation) return Number(workstation[1]) >= 4 ? 16 : Number(workstation[1]) >= 2 ? 6 : 4;

  const rtx = /RTX\s*(\d{2})(\d{2})/i.exec(name);
  if (rtx) {
    const gen = Number(rtx[1]);
    const cls = Number(rtx[2]);
    const ti = /\d{4}\s*Ti/i.test(name);
    let gb: number;
    if (cls >= 90) gb = 24;
    else if (cls >= 80) gb = gen >= 40 ? 16 : gen >= 30 ? 10 : 8;
    else if (cls >= 70) gb = gen >= 40 ? 12 : 8;
    else if (cls >= 60) gb = gen === 30 && !ti ? 12 : gen === 20 ? 6 : 8;
    else gb = gen >= 50 ? 8 : gen >= 40 ? 6 : 4;
    if (laptop) gb = cls >= 90 ? 16 : cls >= 80 ? (gen >= 40 ? 12 : 8) : cls >= 70 ? 8 : cls >= 60 ? (gen >= 40 ? 8 : 6) : Math.min(gb, 6);
    return gb;
  }

  const gtx = /GTX\s*(\d{3,4})/i.exec(name);
  if (gtx) {
    const model = Number(gtx[1]);
    if (model === 1080 || model === 1070) return 8;
    if (model === 1660 || model === 1060) return 6;
    if (model === 1650 || model === 980 || model === 970) return 4;
    return 2;
  }

  const rx = /RX\s*(\d{3,4})/i.exec(name);
  if (rx) {
    const model = Number(rx[1]);
    if (model >= 9000) return model >= 9070 ? 16 : 8;
    if (model >= 7000) return model >= 7900 ? 20 : model >= 7800 ? 16 : model >= 7700 ? 12 : 8;
    if (model >= 6000) return model >= 6800 ? 16 : model >= 6700 ? 10 : model >= 6600 ? 8 : 4;
    if (model >= 5000) return model >= 5700 ? 8 : model >= 5600 ? 6 : 4;
    return 4;
  }

  const arc = /Arc\s*([AB])(\d{3})/i.exec(name);
  if (arc) {
    const model = Number(arc[2]);
    if (arc[1]!.toUpperCase() === "B") return model >= 580 ? 12 : 10;
    return model >= 580 ? 8 : model >= 380 ? 6 : 4;
  }

  return undefined; // integrated, Apple, or a name we don't know: memory is shared
}

export function tierFor(renderer: string, ramGb: number | undefined): MemoryTier {
  const vram = estimateVramGb(renderer);
  if (vram !== undefined) return vram >= 16 ? "max" : vram >= 8 ? "high" : vram >= 6 ? "mid" : "low";
  // Shared memory: go by how much the computer has in total
  return ramGb === undefined ? "low" : ramGb >= 32 ? "high" : ramGb >= 16 ? "mid" : "low";
}

const CAP_KEY = "songgen:tier";
const CAP_DAYS = 7;
const ORDER: MemoryTier[] = ["phone", "low", "mid", "high", "max"];

export function rendererName(): string {
  try {
    const gl = document.createElement("canvas").getContext("webgl");
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    const name = info ? String(gl!.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return name;
  } catch {
    return "";
  }
}

/** A phone or tablet. iPads ask for the desktop site and say "Macintosh", but have a touch screen. */
export function isPhone(): boolean {
  try {
    // For trying phone mode on a computer
    if (sessionStorage.getItem("songgen:phone") === "1") return true;
  } catch {
    /* storage blocked */
  }
  const ua = navigator.userAgent;
  return /Mobi|Android|iPhone|iPad/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

let detected: MemoryTier | undefined;

/** The tier for this computer, lowered if a recent song ran out of memory. */
export function memoryTier(): MemoryTier {
  // A browser tab on a phone gets a few GB at most, whatever the phone has
  detected ??= isPhone() ? "phone" : tierFor(rendererName(), (navigator as Navigator & { deviceMemory?: number }).deviceMemory);
  let tier = detected;
  try {
    const cap = JSON.parse(localStorage.getItem(CAP_KEY) ?? "null") as { tier: MemoryTier; at: number } | null;
    if (cap && Date.now() - cap.at < CAP_DAYS * 86_400_000 && ORDER.indexOf(cap.tier) < ORDER.indexOf(tier)) {
      tier = cap.tier;
    }
  } catch {
    /* no stored cap */
  }
  return tier;
}

/** Remember that this computer needed a lighter setting. */
export function rememberTier(tier: MemoryTier) {
  try {
    localStorage.setItem(CAP_KEY, JSON.stringify({ tier, at: Date.now() }));
  } catch {
    /* storage blocked */
  }
}
