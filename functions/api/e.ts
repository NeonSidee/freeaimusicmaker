// Collects one anonymous usage event from the site.
// No cookies and no stored IP address: a visitor is a hash of IP + browser + a secret salt.
import { ensureSchema, json, secret, sha256Hex, type Env } from "../_lib/db";
import { isBot, readUserAgent } from "../_lib/ua";

const TYPES = new Set([
  "view", "gpu", "make", "done", "fail", "cancel", "setup_start", "setup_done",
  "download", "play", "example", "delete_cache", "theme", "show_more",
  "plan", "fit_fix", "words", "words_on", "waitlist", "share", "rename", "edit",
  "crumb", "crash",
]);

const HOSTING = /amazon|aws|google cloud|google llc|microsoft|azure|ovh|digitalocean|hetzner|linode|akamai|oracle|alibaba|tencent|vultr|choopa|leaseweb|m247|datacamp|contabo|scaleway|online s\.a\.s|hostinger|cdn77|zenlayer|packet|equinix|ionos|kamatera|psychz|colocrossing|quadranet|servers\.com|g-core|gcore|cloudflare|fastly|hivelocity|latitude/i;

function cleanProps(input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  const out: Record<string, string | number | boolean> = {};
  let count = 0;
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (count >= 24 || !/^[a-zA-Z0-9_]{1,32}$/.test(key)) continue;
    if (typeof value === "string") out[key] = value.slice(0, 300);
    else if (typeof value === "number" && Number.isFinite(value)) out[key] = Math.round(value * 1000) / 1000;
    else if (typeof value === "boolean") out[key] = value;
    else continue;
    count += 1;
  }
  return count ? JSON.stringify(out) : null;
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env, waitUntil }) => {
  const ua = request.headers.get("user-agent") ?? "";
  if (isBot(ua)) return new Response(null, { status: 204 });
  // Only the site itself may send events
  const origin = request.headers.get("origin") ?? "";
  const host = new URL(request.url).host;
  if (origin && new URL(origin).host !== host) return new Response(null, { status: 403 });

  let body: { t?: unknown; p?: unknown; r?: unknown };
  try {
    const text = await request.text();
    if (text.length > 4000) return new Response(null, { status: 413 });
    body = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400 });
  }
  const type = typeof body.t === "string" ? body.t : "";
  if (!TYPES.has(type)) return new Response(null, { status: 400 });

  // The owner's own devices say so; their events are kept apart and never counted
  const own = !!body.p && typeof body.p === "object" && (body.p as Record<string, unknown>).own === true;
  if (own) delete (body.p as Record<string, unknown>).own;
  const write = async () => {
    await ensureSchema(env);
    const salt = await secret(env, "visitor_salt");
    const ip = request.headers.get("cf-connecting-ip") ?? "";
    const visitor = (await sha256Hex(`${salt}|${ip}|${ua}`)).slice(0, 16);
    const cf = (request as unknown as { cf?: { country?: string; city?: string; asOrganization?: string } }).cf ?? {};
    const { browser: uaBrowser, os, device } = readUserAgent(ua);
    let props = cleanProps(body.p);
    // Visits from cloud servers are almost always bots and link checkers, not people
    if (cf.asOrganization && HOSTING.test(cf.asOrganization)) {
      const p = props ? JSON.parse(props) : {};
      p.dc = cf.asOrganization.slice(0, 60);
      props = JSON.stringify(p);
    }
    // Brave looks like Chrome from the outside; the page tells us
    const browser = props && JSON.parse(props).brave === true ? "Brave" : uaBrowser;
    let referrer: string | null = null;
    if (typeof body.r === "string" && body.r) {
      try {
        const ref = new URL(body.r);
        if (ref.host !== host && !ref.host.endsWith(".freeaimusicmaker.com") && ref.host !== "freeaimusicmaker.com") {
          referrer = ref.host.replace(/^www\./, "").slice(0, 100);
        }
      } catch {
        /* not a URL */
      }
    }
    const now = Date.now();
    if (own) {
      await env.DB.prepare("INSERT INTO own_events (ts, type, visitor, country, city, browser, os, device, props) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(now, type, visitor, cf.country ?? null, cf.city ?? null, browser, os, device, props)
        .run();
      // Keep only the latest few thousand
      if (Math.random() < 0.02) await env.DB.prepare("DELETE FROM own_events WHERE id < (SELECT MAX(id) - 5000 FROM own_events)").run();
      return;
    }
    await env.DB.prepare(
      "INSERT INTO events (ts, day, type, visitor, country, city, browser, os, device, referrer, props) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(now, new Date(now).toISOString().slice(0, 10), type, visitor, cf.country ?? null, cf.city ?? null, browser, os, device, referrer, props)
      .run();
  };
  waitUntil(write().catch((error) => console.error("event write failed", error)));
  return json({ ok: true }, { status: 202 });
};
