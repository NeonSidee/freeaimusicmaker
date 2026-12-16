// Emails of people who want to hear when High quality (Premium) is out.
// Kept only for that; nothing else is stored with them but the country.
import { ensureSchema, json, type Env } from "../_lib/db";

const EMAIL = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,190}\.[a-z]{2,24}$/i;

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get("origin") ?? "";
  if (!origin || new URL(origin).host !== new URL(request.url).host) return json({ error: "Not allowed" }, { status: 403 });
  let body: { email?: unknown; website?: unknown; source?: unknown };
  try {
    const text = await request.text();
    if (text.length > 1000) return json({ error: "Too long" }, { status: 413 });
    body = JSON.parse(text);
  } catch {
    return json({ error: "Bad request" }, { status: 400 });
  }
  // A field people never see: filled in means a bot
  if (typeof body.website === "string" && body.website !== "") return json({ ok: true });
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (email.length > 254 || !EMAIL.test(email)) return json({ error: "That email doesn't look right." }, { status: 400 });
  const source = typeof body.source === "string" ? body.source.slice(0, 20) : null;
  const country = (request as unknown as { cf?: { country?: string } }).cf?.country ?? null;
  await ensureSchema(env);
  await env.DB.prepare("INSERT OR IGNORE INTO waitlist (email, created, country, source) VALUES (?, ?, ?, ?)")
    .bind(email, Date.now(), country, source)
    .run();
  return json({ ok: true });
};
