// Statistics storage (Cloudflare D1). Tables are created on first use.
export interface Env {
  DB: D1Database;
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    day TEXT NOT NULL,
    type TEXT NOT NULL,
    visitor TEXT NOT NULL,
    session TEXT,
    country TEXT,
    city TEXT,
    browser TEXT,
    os TEXT,
    device TEXT,
    referrer TEXT,
    props TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS events_ts ON events (ts)`,
  `CREATE INDEX IF NOT EXISTS events_type_ts ON events (type, ts)`,
  `CREATE INDEX IF NOT EXISTS events_visitor ON events (visitor)`,
  // The site owner's own devices: kept apart so they never count in the stats
  `CREATE TABLE IF NOT EXISTS own_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    type TEXT NOT NULL,
    visitor TEXT NOT NULL,
    country TEXT,
    city TEXT,
    browser TEXT,
    os TEXT,
    device TEXT,
    props TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS own_events_ts ON own_events (ts)`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS waitlist (
    email TEXT PRIMARY KEY,
    created INTEGER NOT NULL,
    country TEXT,
    source TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS waitlist_tries (who TEXT NOT NULL, ts INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created INTEGER NOT NULL,
    message TEXT NOT NULL,
    contact TEXT,
    country TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS waitlist_tries_who ON waitlist_tries (who, ts)`,
  `CREATE TABLE IF NOT EXISTS passkeys (
    id TEXT PRIMARY KEY,
    public_key TEXT NOT NULL,
    counter INTEGER NOT NULL,
    transports TEXT,
    name TEXT,
    created INTEGER NOT NULL,
    last_used INTEGER
  )`,
];

let ready: Promise<void> | undefined;
export function ensureSchema(env: Env): Promise<void> {
  ready ??= env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql))).then(
    () => undefined,
    (error) => {
      ready = undefined;
      throw error;
    },
  );
  return ready;
}

/** A random secret kept in the settings table, made on first use. */
export async function secret(env: Env, key: string): Promise<string> {
  await ensureSchema(env);
  const found = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
  if (found) return found.value;
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const value = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").bind(key, value).run();
  const stored = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
  return stored!.value;
}

export async function setting(env: Env, key: string): Promise<string | undefined> {
  await ensureSchema(env);
  return (await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>())?.value;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(data), { ...init, headers });
}
