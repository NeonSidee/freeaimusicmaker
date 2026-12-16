// Everything the admin dashboard shows, in one round of queries.
import type { Env } from "./db";

type Row = Record<string, string | number | null>;

export async function stats(env: Env, days: number, tzMinutes: number) {
  const now = Date.now();
  const span = days * 86_400_000;
  const since = now - span;
  const shift = tzMinutes * 60_000; // local day boundaries for the person reading
  const db = env.DB;
  const q = (sql: string, ...args: (string | number)[]) => db.prepare(sql).bind(...args);
  const localDay = `date((ts + ${shift}) / 1000, 'unixepoch')`;
  const top = (column: string, type: string, limit = 12, where = "1") =>
    q(
      `SELECT COALESCE(${column}, 'Unknown') AS label, COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS events
       FROM events WHERE ts >= ? AND type = ? AND ${where} GROUP BY label ORDER BY visitors DESC, events DESC LIMIT ${limit}`,
      since,
      type,
    );
  const prop = (path: string) => `json_extract(props, '$.${path}')`;

  const queries = {
    totals: q(`SELECT type, COUNT(*) AS events, COUNT(DISTINCT visitor) AS visitors FROM events WHERE ts >= ? GROUP BY type`, since),
    previous: q(
      `SELECT type, COUNT(*) AS events, COUNT(DISTINCT visitor) AS visitors FROM events WHERE ts >= ? AND ts < ? GROUP BY type`,
      since - span,
      since,
    ),
    visitors: q(`SELECT COUNT(DISTINCT visitor) AS n FROM events WHERE ts >= ?`, since),
    previousVisitors: q(`SELECT COUNT(DISTINCT visitor) AS n FROM events WHERE ts >= ? AND ts < ?`, since - span, since),
    live: q(`SELECT COUNT(DISTINCT visitor) AS n FROM events WHERE ts >= ?`, now - 5 * 60_000),
    daily: q(
      `SELECT ${localDay} AS day,
              COUNT(DISTINCT visitor) AS visitors,
              SUM(type = 'view') AS views,
              SUM(type = 'done') AS songs,
              SUM(type = 'download') AS downloads,
              SUM(type = 'fail') AS failures
       FROM events WHERE ts >= ? GROUP BY day ORDER BY day`,
      since,
    ),
    hours: q(
      `SELECT CAST(strftime('%H', (ts + ${shift}) / 1000, 'unixepoch') AS INTEGER) AS hour, COUNT(DISTINCT visitor) AS visitors
       FROM events WHERE ts >= ? AND type = 'view' GROUP BY hour ORDER BY hour`,
      since,
    ),
    countries: top("country", "view"),
    cities: q(
      `SELECT COALESCE(city, 'Unknown') || ', ' || COALESCE(country, '?') AS label, COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS events
       FROM events WHERE ts >= ? AND type = 'view' GROUP BY label ORDER BY visitors DESC LIMIT 12`,
      since,
    ),
    browsers: top("browser", "view", 8),
    systems: top("os", "view", 8),
    devices: top("device", "view", 4),
    referrers: top("referrer", "view", 12),
    pages: top(prop("path"), "view", 8),
    languages: top(prop("lang"), "view", 10),
    gpus: top(prop("renderer"), "gpu", 15, `${prop("renderer")} IS NOT NULL`),
    gpuVendors: top(prop("vendor"), "gpu", 8, `${prop("ok")} = 1`),
    tiers: top(prop("tier"), "gpu", 5, `${prop("ok")} = 1`),
    unsupported: q(
      `SELECT COALESCE(${prop("reason")}, 'Unknown') AS label, COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS events
       FROM events WHERE ts >= ? AND type = 'gpu' AND ${prop("ok")} = 0 GROUP BY label ORDER BY visitors DESC LIMIT 10`,
      since,
    ),
    lengths: top(prop("seconds"), "done", 6),
    models: top(prop("model"), "done", 4),
    vocalLanguages: top(prop("language"), "make", 10),
    styles: top(`substr(${prop("style")}, 1, 60)`, "make", 12),
    sources: top(prop("source"), "make", 6),
    formats: top(prop("format"), "download", 4),
    errors: q(
      `SELECT COALESCE(substr(${prop("message")}, 1, 120), 'Unknown') AS label, COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS events
       FROM events WHERE ts >= ? AND type = 'fail' GROUP BY label ORDER BY events DESC LIMIT 10`,
      since,
    ),
    speed: q(
      `SELECT ${prop("seconds")} AS seconds,
              COUNT(*) AS songs,
              ROUND(AVG(${prop("ms")}) / 1000.0, 1) AS avgSeconds,
              ROUND(MIN(${prop("ms")}) / 1000.0, 1) AS fastest,
              ROUND(AVG(CASE WHEN ${prop("firstRun")} = 0 THEN ${prop("ms")} END) / 1000.0, 1) AS warmAvg
       FROM events WHERE ts >= ? AND type = 'done' GROUP BY seconds ORDER BY seconds`,
      since,
    ),
    speedByGpu: q(
      `SELECT g.label AS label, COUNT(*) AS songs, ROUND(AVG(${prop("ms")} * 60.0 / ${prop("seconds")}) / 1000.0, 1) AS perMinute
       FROM events d JOIN (
         SELECT visitor, MAX(json_extract(props, '$.renderer')) AS label FROM events WHERE type = 'gpu' AND ts >= ? GROUP BY visitor
       ) g ON g.visitor = d.visitor
       WHERE d.ts >= ? AND d.type = 'done' AND ${prop("seconds")} > 0 GROUP BY label ORDER BY songs DESC LIMIT 10`,
      since - 30 * 86_400_000,
      since,
    ),
    setup: q(
      `SELECT COUNT(*) AS finished, ROUND(AVG(${prop("sec")}), 0) AS avgSeconds, ROUND(AVG(${prop("mbps")}), 1) AS avgMbps
       FROM events WHERE ts >= ? AND type = 'setup_done'`,
      since,
    ),
    funnel: q(
      `SELECT
         COUNT(DISTINCT CASE WHEN type = 'view' THEN visitor END) AS visited,
         COUNT(DISTINCT CASE WHEN type = 'gpu' AND ${prop("ok")} = 1 THEN visitor END) AS canRun,
         COUNT(DISTINCT CASE WHEN type = 'make' THEN visitor END) AS tried,
         COUNT(DISTINCT CASE WHEN type = 'done' THEN visitor END) AS made,
         COUNT(DISTINCT CASE WHEN type = 'download' THEN visitor END) AS downloaded
       FROM events WHERE ts >= ?`,
      since,
    ),
    returning: q(
      `SELECT COUNT(*) AS n FROM (SELECT visitor FROM events WHERE ts >= ? AND type = 'view' GROUP BY visitor HAVING COUNT(DISTINCT ${localDay}) > 1)`,
      since,
    ),
    topVisitors: q(
      `SELECT visitor, MAX(country) AS country, MAX(city) AS city, MAX(browser) AS browser, MAX(os) AS os,
              SUM(type = 'view') AS views, SUM(type = 'done') AS songs, SUM(type = 'download') AS downloads,
              MIN(ts) AS first, MAX(ts) AS last
       FROM events WHERE ts >= ? GROUP BY visitor ORDER BY songs DESC, downloads DESC, views DESC LIMIT 25`,
      since,
    ),
  };

  const names = Object.keys(queries) as (keyof typeof queries)[];
  const results = await db.batch(names.map((name) => queries[name]));
  const out: Record<string, Row[]> = {};
  names.forEach((name, i) => {
    out[name] = (results[i]?.results ?? []) as Row[];
  });
  return { days, generatedAt: now, ...out };
}
