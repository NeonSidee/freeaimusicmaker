// Signed, expiring tokens kept in HttpOnly cookies: the admin session and
// the passkey challenge in flight.
import { secret, type Env } from "./db";

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function key(env: Env) {
  return crypto.subtle.importKey("raw", enc.encode(await secret(env, "session_secret")), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

export async function sign(env: Env, data: Record<string, unknown>, ttlSeconds: number): Promise<string> {
  const payload = b64url(enc.encode(JSON.stringify({ ...data, exp: Date.now() + ttlSeconds * 1000 })));
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", await key(env), enc.encode(payload)));
  return `${payload}.${b64url(mac)}`;
}

export async function verify<T extends Record<string, unknown>>(env: Env, token: string | undefined): Promise<T | undefined> {
  if (!token) return undefined;
  const [payload, mac] = token.split(".");
  if (!payload || !mac) return undefined;
  try {
    const ok = await crypto.subtle.verify("HMAC", await key(env), fromB64url(mac), enc.encode(payload));
    if (!ok) return undefined;
    const data = JSON.parse(new TextDecoder().decode(fromB64url(payload))) as T & { exp: number };
    return data.exp > Date.now() ? data : undefined;
  } catch {
    return undefined;
  }
}

export function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}

export function cookie(name: string, value: string, maxAge: number): string {
  return `${name}=${value}; Path=/api/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}
