// Admin API: passkey sign-in and the statistics behind /admin.
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { ensureSchema, json, setting, sha256Hex, type Env } from "../../_lib/db";
import { cookie, readCookie, sign, verify } from "../../_lib/session";
import { stats } from "../../_lib/stats";

const RP_NAME = "Free AI Music Maker admin";
const SESSION_DAYS = 14;

function rp(request: Request) {
  const url = new URL(request.url);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  return {
    // One passkey works on the bare domain and www
    id: local ? url.hostname : "freeaimusicmaker.com",
    origins: local ? [url.origin] : ["https://freeaimusicmaker.com", "https://www.freeaimusicmaker.com"],
    allowed: local || url.hostname === "freeaimusicmaker.com" || url.hostname === "www.freeaimusicmaker.com",
  };
}

interface PasskeyRow {
  id: string;
  public_key: string;
  counter: number;
  transports: string | null;
  name: string | null;
  created: number;
  last_used: number | null;
}

async function signedIn(request: Request, env: Env): Promise<boolean> {
  return Boolean(await verify(env, readCookie(request, "fam_admin")));
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const { request, env, params } = context;
  const path = ((params.path as string[] | undefined) ?? []).join("/");
  const method = request.method;
  const site = rp(request);
  if (!site.allowed) return json({ error: "Open the admin page on freeaimusicmaker.com" }, { status: 403 });
  // Writes only from our own pages
  if (method === "POST") {
    const origin = request.headers.get("origin");
    if (!origin || !site.origins.includes(origin)) return json({ error: "Bad origin" }, { status: 403 });
  }
  await ensureSchema(env);
  const passkeys = (await env.DB.prepare("SELECT * FROM passkeys").all<PasskeyRow>()).results;

  // ---- status: what the sign-in screen should offer ----
  // One extra device code for the owner's Mac (16 Dec 2026), asked for in chat. Works once, until it expires.
  const BOOT_HASH = "3a64b32f9c9e5dffb665e320ce133a5898cc057c1574963cbf1d52ae52a1429e";
  if (Date.now() < 1797403180000 && !(await setting(env, "boot_used_3a64b32f")) && !(await setting(env, "setup_code_hash"))) {
    await env.DB.batch([
      env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('setup_code_hash', ?)").bind(BOOT_HASH),
      env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('setup_code_until', ?)").bind("1797403180000"),
      env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('boot_used_3a64b32f', '1')"),
    ]);
  }
  if (path === "status" && method === "GET") {
    return json({ signedIn: await signedIn(request, env), hasPasskey: passkeys.length > 0, setupReady: Boolean(await setting(env, "setup_code_hash")) });
  }

  // ---- add a passkey: with the one-time setup code, or while signed in ----
  if (path.startsWith("register/") && Number((await setting(env, "setup_code_until")) ?? Infinity) < Date.now()) {
    await env.DB.prepare("DELETE FROM settings WHERE key IN ('setup_code_hash', 'setup_code_until')").run();
  }
  if (path === "register/options" && method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { code?: string };
    const authorised = await signedIn(request, env);
    if (!authorised) {
      const hash = await setting(env, "setup_code_hash");
      if (!hash) return json({ error: "Sign in with your passkey to add another one." }, { status: 403 });
      if (!body.code || (await sha256Hex(body.code.trim().toUpperCase())) !== hash) return json({ error: "That setup code isn't right." }, { status: 403 });
    }
    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID: site.id,
      userName: "admin",
      userDisplayName: "Site admin",
      userID: new TextEncoder().encode("freeaimusicmaker-admin"),
      attestationType: "none",
      excludeCredentials: passkeys.map((p) => ({ id: p.id, transports: p.transports ? JSON.parse(p.transports) : undefined })),
      authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
    });
    const token = await sign(env, { challenge: options.challenge, purpose: "register", code: body.code ?? "" }, 300);
    return json(options, { headers: { "set-cookie": cookie("fam_challenge", token, 300) } });
  }

  if (path === "register/verify" && method === "POST") {
    const pending = await verify<{ challenge: string; purpose: string; code: string }>(env, readCookie(request, "fam_challenge"));
    if (!pending || pending.purpose !== "register") return json({ error: "That took too long. Try again." }, { status: 400 });
    const authorised = await signedIn(request, env);
    if (!authorised) {
      const hash = await setting(env, "setup_code_hash");
      if (!hash || (await sha256Hex(pending.code.trim().toUpperCase())) !== hash) return json({ error: "Not allowed." }, { status: 403 });
    }
    const body = (await request.json()) as { response: Parameters<typeof verifyRegistrationResponse>[0]["response"]; name?: string };
    let result;
    try {
      result = await verifyRegistrationResponse({
        response: body.response,
        expectedChallenge: pending.challenge,
        expectedOrigin: site.origins,
        expectedRPID: site.id,
        requireUserVerification: false,
      });
    } catch (error) {
      return json({ error: `The passkey couldn't be checked: ${String(error)}` }, { status: 400 });
    }
    if (!result.verified || !result.registrationInfo) return json({ error: "The passkey couldn't be checked." }, { status: 400 });
    const { credential } = result.registrationInfo;
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO passkeys (id, public_key, counter, transports, name, created) VALUES (?, ?, ?, ?, ?, ?)").bind(
        credential.id,
        isoBase64URL.fromBuffer(credential.publicKey),
        credential.counter,
        JSON.stringify(credential.transports ?? []),
        (body.name ?? "").slice(0, 60) || null,
        now,
      ),
      // The setup code works once
      env.DB.prepare("DELETE FROM settings WHERE key = 'setup_code_hash'"),
    ]);
    const session = await sign(env, { admin: true }, SESSION_DAYS * 86400);
    const headers = new Headers();
    headers.append("set-cookie", cookie("fam_admin", session, SESSION_DAYS * 86400));
    headers.append("set-cookie", cookie("fam_challenge", "", 0));
    return json({ ok: true }, { headers });
  }

  // ---- sign in ----
  if (path === "login/options" && method === "POST") {
    if (passkeys.length === 0) return json({ error: "No passkey has been set up yet." }, { status: 400 });
    const options = await generateAuthenticationOptions({
      rpID: site.id,
      allowCredentials: passkeys.map((p) => ({ id: p.id, transports: p.transports ? JSON.parse(p.transports) : undefined })),
      userVerification: "preferred",
    });
    const token = await sign(env, { challenge: options.challenge, purpose: "login" }, 300);
    return json(options, { headers: { "set-cookie": cookie("fam_challenge", token, 300) } });
  }

  if (path === "login/verify" && method === "POST") {
    const pending = await verify<{ challenge: string; purpose: string }>(env, readCookie(request, "fam_challenge"));
    if (!pending || pending.purpose !== "login") return json({ error: "That took too long. Try again." }, { status: 400 });
    const body = (await request.json()) as { response: Parameters<typeof verifyAuthenticationResponse>[0]["response"] };
    const stored = passkeys.find((p) => p.id === body.response?.id);
    if (!stored) return json({ error: "That passkey isn't registered here." }, { status: 403 });
    let result;
    try {
      result = await verifyAuthenticationResponse({
        response: body.response,
        expectedChallenge: pending.challenge,
        expectedOrigin: site.origins,
        expectedRPID: site.id,
        requireUserVerification: false,
        credential: {
          id: stored.id,
          publicKey: isoBase64URL.toBuffer(stored.public_key),
          counter: stored.counter,
          transports: stored.transports ? JSON.parse(stored.transports) : undefined,
        },
      });
    } catch (error) {
      return json({ error: `Sign-in failed: ${String(error)}` }, { status: 403 });
    }
    if (!result.verified) return json({ error: "Sign-in failed." }, { status: 403 });
    await env.DB.prepare("UPDATE passkeys SET counter = ?, last_used = ? WHERE id = ?")
      .bind(result.authenticationInfo.newCounter, Date.now(), stored.id)
      .run();
    const session = await sign(env, { admin: true }, SESSION_DAYS * 86400);
    const headers = new Headers();
    headers.append("set-cookie", cookie("fam_admin", session, SESSION_DAYS * 86400));
    headers.append("set-cookie", cookie("fam_challenge", "", 0));
    return json({ ok: true }, { headers });
  }

  if (path === "logout" && method === "POST") {
    return json({ ok: true }, { headers: { "set-cookie": cookie("fam_admin", "", 0) } });
  }

  // ---- everything below needs a session ----
  if (!(await signedIn(request, env))) return json({ error: "Sign in first." }, { status: 401 });

  if (path === "stats" && method === "GET") {
    const url = new URL(request.url);
    const days = Math.min(3650, Math.max(1, Number(url.searchParams.get("days") ?? 7) || 7));
    const offset = Math.max(-840, Math.min(840, Number(url.searchParams.get("tz") ?? 0) || 0));
    return json(await stats(env, days, offset));
  }

  if (path === "events" && method === "GET") {
    const url = new URL(request.url);
    const before = Number(url.searchParams.get("before") ?? 0) || Number.MAX_SAFE_INTEGER;
    const type = url.searchParams.get("type");
    const visitor = url.searchParams.get("visitor");
    let sql = "SELECT id, ts, type, visitor, country, city, browser, os, device, referrer, props FROM events WHERE ts < ?";
    const args: (string | number)[] = [before];
    if (type) {
      sql += " AND type = ?";
      args.push(type);
    }
    if (visitor) {
      sql += " AND visitor = ?";
      args.push(visitor);
    }
    sql += " ORDER BY ts DESC, id DESC LIMIT 100";
    return json((await env.DB.prepare(sql).bind(...args).all()).results);
  }

  // The owner's own devices (not counted anywhere else), for checking how the site behaves on them
  if (path === "own" && method === "GET") {
    await ensureSchema(env);
    return json(
      (await env.DB.prepare("SELECT id, ts, type, visitor, country, city, browser, os, device, props FROM own_events ORDER BY ts DESC, id DESC LIMIT 150").all())
        .results,
    );
  }

  // Start the stats over. Passkeys, settings and the waitlist are kept unless asked.
  if (path === "reset" && method === "POST") {
    await ensureSchema(env);
    const body = (await request.json().catch(() => ({}))) as { confirm?: string; waitlist?: boolean };
    if (body.confirm !== "RESET") return json({ error: "Confirm with RESET." }, { status: 400 });
    const statements = [env.DB.prepare("DELETE FROM events"), env.DB.prepare("DELETE FROM own_events"), env.DB.prepare("DELETE FROM waitlist_tries")];
    if (body.waitlist) statements.push(env.DB.prepare("DELETE FROM waitlist"));
    await env.DB.batch(statements);
    return json({ ok: true });
  }

  // A one-time code for adding a passkey on a new device (works once, for 30 minutes)
  if (path === "setup-code" && method === "POST") {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    const raw = [...bytes].map((b) => chars[b % chars.length]).join("");
    const code = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8)}`;
    await env.DB.batch([
      env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('setup_code_hash', ?)").bind(await sha256Hex(code)),
      env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('setup_code_until', ?)").bind(String(Date.now() + 30 * 60_000)),
    ]);
    return json({ code });
  }

  if (path === "waitlist" && method === "GET") {
    await ensureSchema(env);
    return json((await env.DB.prepare("SELECT email, created, country, source FROM waitlist ORDER BY created DESC LIMIT 5000").all()).results);
  }

  if (path === "passkeys" && method === "GET") {
    return json(passkeys.map((p) => ({ id: p.id.slice(0, 10), name: p.name, created: p.created, lastUsed: p.last_used })));
  }

  return json({ error: "Not found" }, { status: 404 });
};
