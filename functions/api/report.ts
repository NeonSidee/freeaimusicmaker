// Reports from the terms page: a song that breaks the rules or someone's rights.
import { ensureSchema, json, secret, sha256Hex, type Env } from "../_lib/db";

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get("origin") ?? "";
  if (!origin || new URL(origin).host !== new URL(request.url).host) return json({ error: "Not allowed" }, { status: 403 });
  let body: { message?: unknown; contact?: unknown; website?: unknown };
  try {
    const text = await request.text();
    if (text.length > 6000) return json({ error: "That's too long." }, { status: 413 });
    body = JSON.parse(text);
  } catch {
    return json({ error: "Bad request" }, { status: 400 });
  }
  // A field people never see: filled in means a bot
  if (typeof body.website === "string" && body.website !== "") return json({ ok: true });
  const message = typeof body.message === "string" ? body.message.trim().slice(0, 4000) : "";
  if (message.length < 10) return json({ error: "Please say a bit more about what's wrong." }, { status: 400 });
  const contact = typeof body.contact === "string" ? body.contact.trim().slice(0, 200) || null : null;
  const country = (request as unknown as { cf?: { country?: string } }).cf?.country ?? null;
  await ensureSchema(env);
  // At most 5 reports an hour from one connection; only a salted hash of it is kept, for a day
  const salt = await secret(env, "visitor_salt");
  const who = (await sha256Hex(`${salt}|report|${request.headers.get("cf-connecting-ip") ?? ""}`)).slice(0, 24);
  const now = Date.now();
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM waitlist_tries WHERE who = ? AND ts > ?").bind(who, now - 3_600_000).first<{ n: number }>();
  if ((recent?.n ?? 0) >= 5) return json({ error: "Too many reports. Please try again later." }, { status: 429 });
  await env.DB.batch([
    env.DB.prepare("INSERT INTO waitlist_tries (who, ts) VALUES (?, ?)").bind(who, now),
    env.DB.prepare("INSERT INTO reports (created, message, contact, country) VALUES (?, ?, ?, ?)").bind(now, message, contact, country),
  ]);
  return json({ ok: true });
};
