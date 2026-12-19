// Site owner's stats page: passkey sign-in, then a dashboard of usage.
import "@fontsource-variable/bricolage-grotesque/opsz.css";
import "@fontsource-variable/instrument-sans";
import "./admin.css";
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { markOwnDevice } from "./track";

type Row = Record<string, string | number | null>;
interface Stats {
  days: number;
  generatedAt: number;
  [key: string]: Row[] | number;
}

const app = document.getElementById("app")!;
const api = (path: string, init?: RequestInit) =>
  fetch(`/api/admin/${path}`, { credentials: "same-origin", ...init, headers: { "content-type": "application/json", ...init?.headers } });
const post = (path: string, body: unknown = {}) => api(path, { method: "POST", body: JSON.stringify(body) });

const esc = (value: unknown) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const num = (value: unknown) => Number(value ?? 0) || 0;
const fmt = (value: unknown) => num(value).toLocaleString("en-GB");
const ago = (ts: number) => {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
};
const flag = (code: unknown) =>
  typeof code === "string" && /^[A-Z]{2}$/.test(code)
    ? String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0)))
    : "";
const countryName = (code: unknown) => {
  if (typeof code !== "string" || !/^[A-Z]{2}$/.test(code)) return String(code ?? "Unknown");
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
};

// ---------- sign-in ----------

async function start() {
  const status = (await (await api("status")).json()) as { signedIn: boolean; hasPasskey: boolean; setupReady: boolean };
  if (status.signedIn) return dashboard();
  signIn(status);
}

function signIn(status: { hasPasskey: boolean; setupReady: boolean }) {
  const setup = !status.hasPasskey;
  app.innerHTML = `
    <main class="gate">
      <div class="gate-card">
        <img src="/favicon.svg" alt="" width="44" height="44" />
        <h1>${setup ? "Set up your passkey" : "Site stats"}</h1>
        <p>${
          setup
            ? status.setupReady
              ? "Enter the one-time setup code, then save a passkey on this device (fingerprint, face or PIN)."
              : "No passkey is set up and there's no setup code. Ask for a new setup code."
            : "Sign in with the passkey saved on your device."
        }</p>
        ${setup && status.setupReady ? `<input id="code" placeholder="Setup code" autocomplete="one-time-code" spellcheck="false" />` : ""}
        ${!setup || status.setupReady ? `<button id="go" class="primary">${setup ? "Create passkey" : "Sign in with passkey"}</button>` : ""}
        <p class="gate-error" id="err" hidden></p>
      </div>
    </main>`;
  const err = document.getElementById("err")!;
  const fail = (text: string) => {
    err.textContent = text;
    err.hidden = false;
  };
  if (!browserSupportsWebAuthn()) fail("This browser can't use passkeys. Try Chrome, Edge or Safari.");
  document.getElementById("go")?.addEventListener("click", async () => {
    err.hidden = true;
    try {
      if (setup) {
        const code = (document.getElementById("code") as HTMLInputElement).value;
        const res = await post("register/options", { code });
        const options = await res.json();
        if (!res.ok) return fail(options.error);
        const response = await startRegistration({ optionsJSON: options });
        const name = navigator.userAgent.includes("Windows") ? "Windows PC" : navigator.platform || "Device";
        const done = await post("register/verify", { response, name });
        if (!done.ok) return fail((await done.json()).error);
      } else {
        const res = await post("login/options");
        const options = await res.json();
        if (!res.ok) return fail(options.error);
        const response = await startAuthentication({ optionsJSON: options });
        const done = await post("login/verify", { response });
        if (!done.ok) return fail((await done.json()).error);
      }
      dashboard();
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      fail(/abort|cancel|not allowed/i.test(text) ? "Cancelled. Try again when you're ready." : text);
    }
  });
}

// ---------- dashboard ----------

const RANGES: [number, string][] = [
  [1, "24 hours"],
  [7, "7 days"],
  [30, "30 days"],
  [90, "90 days"],
  [3650, "All time"],
];
let days = Number(sessionStorage.getItem("admin:days") ?? 7) || 7;
let refreshTimer = 0;
let eventFilter: { type?: string; visitor?: string } = {};

async function dashboard() {
  // Whoever signs in here is the owner: this device stops counting in the stats
  markOwnDevice();
  app.innerHTML = `
    <header class="top">
      <a class="brand" href="/"><img src="/favicon.svg" alt="" width="28" height="28" />Site stats</a>
      <div class="ranges" role="tablist">${RANGES.map(
        ([d, label]) => `<button role="tab" data-days="${d}" aria-selected="${d === days}">${label}</button>`,
      ).join("")}</div>
      <span class="live" id="live"></span>
      <details class="menu">
        <summary class="ghost" aria-label="More">•••</summary>
        <div class="menu-list">
          <button id="add-key">Add a passkey device</button>
          <button id="reset">Reset all stats…</button>
          <button id="logout">Sign out</button>
        </div>
      </details>
    </header>
    <main class="dash" id="dash"><p class="loading">Loading…</p></main>
    <div class="tip" id="tip" hidden></div>`;
  for (const button of app.querySelectorAll<HTMLButtonElement>(".ranges button")) {
    button.addEventListener("click", () => {
      days = Number(button.dataset.days);
      sessionStorage.setItem("admin:days", String(days));
      for (const b of app.querySelectorAll(".ranges button")) b.setAttribute("aria-selected", String(b === button));
      void load();
    });
  }
  document.getElementById("logout")!.addEventListener("click", async () => {
    await post("logout");
    location.reload();
  });
  document.getElementById("add-key")!.addEventListener("click", async () => {
    try {
      const res = await post("register/options");
      const options = await res.json();
      if (!res.ok) return alertBox(options.error);
      const response = await startRegistration({ optionsJSON: options });
      const done = await post("register/verify", { response, name: navigator.platform || "Device" });
      alertBox(done.ok ? "Passkey added. You can now sign in from that device too." : (await done.json()).error);
    } catch (error) {
      alertBox(String(error instanceof Error ? error.message : error));
    }
  });
  document.getElementById("reset")!.addEventListener("click", async () => {
    if (prompt("This deletes every visit and event so the stats start from zero. The waitlist and passkeys stay.\n\nType RESET to confirm.") !== "RESET") return;
    const res = await post("reset", { confirm: "RESET" });
    alertBox(res.ok ? "Stats reset. Starting fresh." : "Couldn't reset.");
    void load();
  });
  await load();
  window.clearInterval(refreshTimer);
  // Activity is what matters most here, so it updates often; totals once a minute
  let tick = 0;
  refreshTimer = window.setInterval(() => {
    if (document.hidden) return;
    tick += 1;
    if (tick % 4 === 0) void load(true);
    else if (!paging) void feed(true);
  }, 15_000);
}

function alertBox(text: string) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = text;
  document.body.append(el);
  window.setTimeout(() => el.remove(), 5000);
}

async function load(quiet = false) {
  const dash = document.getElementById("dash")!;
  if (!quiet) dash.classList.add("busy");
  const res = await api(`stats?days=${days}&tz=${-new Date().getTimezoneOffset()}`);
  if (res.status === 401) return start();
  const data = (await res.json()) as Stats;
  dash.classList.remove("busy");
  render(data);
  void loadWaitlist();
  void loadReports();
}

const rows = (data: Stats, key: string) => (data[key] as Row[]) ?? [];
async function loadWaitlist() {
  const body = document.getElementById("waitlist-body");
  if (!body) return;
  try {
    const response = await fetch("/api/admin/waitlist");
    const list = (await response.json()) as { email: string; created: number; country: string | null; source: string | null }[];
    document.getElementById("waitlist-count")!.textContent = `${fmt(list.length)} ${list.length === 1 ? "email" : "emails"}`;
    const kpi = document.getElementById("waitlist-kpi");
    if (kpi) kpi.textContent = fmt(list.length);
    if (list.length === 0) {
      body.innerHTML = '<p class="sub">No one yet.</p>';
      return;
    }
    body.innerHTML = `<p><button type="button" class="copy-emails">Copy all emails</button></p>${table(list as unknown as Row[], [
      ["Email", (r) => String(r.email)],
      ["Joined", (r) => new Date(Number(r.created)).toLocaleString()],
      ["Country", (r) => String(r.country ?? "")],
    ])}`;
    body.querySelector<HTMLButtonElement>(".copy-emails")!.addEventListener("click", (event) => {
      void navigator.clipboard.writeText(list.map((r) => r.email).join("\n"));
      (event.target as HTMLButtonElement).textContent = "Copied";
    });
  } catch {
    body.innerHTML = '<p class="sub">Couldn\'t load the waitlist.</p>';
  }
}

async function loadReports() {
  const body = document.getElementById("reports-body");
  if (!body) return;
  try {
    const list = (await (await fetch("/api/admin/reports")).json()) as { created: number; message: string; contact: string | null; country: string | null }[];
    document.getElementById("reports-count")!.textContent = list.length ? `${fmt(list.length)} to read` : "none";
    body.innerHTML = list.length
      ? table(list as unknown as Row[], [
          ["When", (r) => new Date(Number(r.created)).toLocaleString()],
          ["Report", (r) => String(r.message)],
          ["Contact", (r) => String(r.contact ?? "")],
          ["Country", (r) => String(r.country ?? "")],
        ])
      : '<p class="sub">No reports.</p>';
  } catch {
    body.innerHTML = '<p class="sub">Couldn\'t load reports.</p>';
  }
}

function typeTotals(list: Row[]) {
  const map: Record<string, { events: number; visitors: number }> = {};
  for (const r of list) map[String(r.type)] = { events: num(r.events), visitors: num(r.visitors) };
  return (type: string, field: "events" | "visitors" = "events") => map[type]?.[field] ?? 0;
}

function change(now: number, before: number) {
  if (before === 0) return now > 0 ? `<span class="delta up">new</span>` : "";
  const pct = Math.round(((now - before) / before) * 100);
  if (pct === 0) return `<span class="delta">±0%</span>`;
  return `<span class="delta ${pct > 0 ? "up" : "down"}">${pct > 0 ? "▲" : "▼"} ${Math.abs(pct)}%</span>`;
}

function render(data: Stats) {
  const t = typeTotals(rows(data, "totals"));
  const p = typeTotals(rows(data, "previous"));
  const visitors = num(rows(data, "visitors")[0]?.n);
  const prevVisitors = num(rows(data, "previousVisitors")[0]?.n);
  document.getElementById("live")!.innerHTML = `<i></i>${fmt(rows(data, "live")[0]?.n)} on the site now`;
  const made = t("done");
  const failed = t("fail");
  const success = made + failed ? Math.round((made / (made + failed)) * 100) : 0;
  const setup = rows(data, "setup")[0] ?? {};
  const returning = num(rows(data, "returning")[0]?.n);
  const compare = days < 3650;


  const dash = document.getElementById("dash")!;
  const avgMake = rows(data, "speed").reduce((acc, r) => (r.warmAvg == null ? acc : [acc[0] + num(r.warmAvg) * num(r.songs), acc[1] + num(r.songs)]), [0, 0]);
  const kpis: [string, string, string][] = [
    ["Visitors", fmt(visitors), compare ? change(visitors, prevVisitors) : ""],
    ["Songs made", fmt(made), compare ? change(made, p("done")) : ""],
    ["Downloads", fmt(t("download")), compare ? change(t("download"), p("download")) : ""],
    ["Worked", made + failed ? `${success}%` : "–", failed ? `<span class="delta down">${fmt(failed)} failed</span>` : ""],
    ["Avg song", avgMake[1] ? `${Math.round(avgMake[0] / avgMake[1])} s` : "–", ""],
    ["Waitlist", `<span id="waitlist-kpi">–</span>`, ""],
  ];

  dash.innerHTML = `
    <section class="kpis">
      ${kpis.map(([label, value, note]) => `<div class="kpi"><span class="kpi-label">${label}</span><span class="kpi-value">${value}</span>${note ? `<span class="kpi-note">${note}</span>` : ""}</div>`).join("")}
    </section>

    <div class="layout">
      <section class="panel activity" id="activity">
        <div class="activity-head">
          <h2>Latest activity <span class="sub">one card per visit, newest first</span></h2>
          <div class="filters">
            <select id="type-filter" aria-label="Show only">
              <option value="">Everything</option>
              ${Object.entries(EVENT_NAMES)
                .map(([value, label]) => `<option value="${value}" ${eventFilter.type === value ? "selected" : ""}>${label}</option>`)
                .join("")}
            </select>
            <span id="visitor-filter"></span>
          </div>
        </div>
        <ol class="visits" id="feed"></ol>
        <button class="ghost more" id="more">Older</button>
      </section>

      <aside class="side">
        ${list("Countries", rows(data, "countries").slice(0, 6), (r) => `${flag(r.label)} ${esc(countryName(r.label))}`)}
        ${list("Devices", rows(data, "devices").slice(0, 4))}
        ${list("Graphics cards", rows(data, "gpus").slice(0, 6), (r) => esc(cleanGpu(r.label)))}
        ${list("Why it couldn't run", rows(data, "unsupported").slice(0, 5), undefined, "Nobody blocked")}
        ${list("Errors", rows(data, "errors").slice(0, 5), undefined, "No errors", "events", "times")}
        ${list("Styles typed", rows(data, "styles").slice(0, 8), undefined, undefined, "events", "times")}
      </aside>
    </div>

    <details class="panel fold" id="own">
      <summary><h2>Your own devices <span class="sub">not counted anywhere above</span></h2></summary>
      <ol class="visits" id="own-feed"><li class="empty">Loading…</li></ol>
    </details>

    <details class="panel fold" id="reports">
      <summary><h2>Reports <span class="sub" id="reports-count"></span></h2></summary>
      <div id="reports-body"><p class="sub">Loading…</p></div>
    </details>

    <details class="panel fold" id="waitlist">
      <summary><h2>Premium waitlist <span class="sub" id="waitlist-count"></span></h2></summary>
      <div id="waitlist-body"><p class="sub">Loading…</p></div>
    </details>

    <details class="panel fold">
      <summary><h2>More stats <span class="sub">trends, funnel, speed, everything else</span></h2></summary>
      <div class="more-grid">
        <section class="panel wide">
          <h2>Over time</h2>
          <div class="multiples">
            ${spark(rows(data, "daily"), "visitors", "Visitors")}
            ${spark(rows(data, "daily"), "songs", "Songs made")}
            ${spark(rows(data, "daily"), "downloads", "Downloads")}
          </div>
        </section>
        <section class="panel">
          <h2>From visit to download</h2>
          ${funnel(rows(data, "funnel")[0] ?? {})}
        </section>
        <section class="panel">
          <h2>Busiest hours <span class="sub">your time</span></h2>
          ${hours(rows(data, "hours"))}
        </section>
        <section class="panel">
          <h2>Speed by song length</h2>
          ${table(rows(data, "speed"), [
            ["Length", (r) => lengthName(r.seconds)],
            ["Songs", (r) => fmt(r.songs)],
            ["Average", (r) => (r.avgSeconds == null ? "–" : `${r.avgSeconds} s`)],
            ["No setup", (r) => (r.warmAvg == null ? "–" : `${r.warmAvg} s`)],
            ["Fastest", (r) => (r.fastest == null ? "–" : `${r.fastest} s`)],
          ])}
        </section>
        <section class="panel">
          <h2>Speed by graphics card <span class="sub">s per minute of song</span></h2>
          ${table(rows(data, "speedByGpu"), [
            ["Card", (r) => cleanGpu(r.label)],
            ["Songs", (r) => fmt(r.songs)],
            ["Per min", (r) => (r.perMinute == null ? "–" : `${r.perMinute} s`)],
          ])}
        </section>
        <section class="panel">
          <h2>Other numbers</h2>
          ${table(
            [
              { k: "Page views", v: fmt(t("view")) },
              { k: "Songs played", v: fmt(t("play")) },
              { k: "Came back another day", v: fmt(returning) },
              { k: "Downloads of the AI finished", v: `${fmt(setup.finished)}${setup.avgSeconds ? ` (avg ${fmt(setup.avgSeconds)} s, ${setup.avgMbps} MB/s)` : ""}` },
              { k: "Cancelled", v: fmt(t("cancel")) },
            ],
            [["", (r) => String(r.k)], ["", (r) => String(r.v)]],
          )}
        </section>
        ${list("Cities", rows(data, "cities"), (r) => `${flag(String(r.label).slice(-2))} ${esc(String(r.label).slice(0, -4))}`)}
        ${list("Where they came from", rows(data, "referrers"), (r) => (r.label === "Unknown" ? "Direct or hidden" : esc(r.label)))}
        ${list("Browsers", rows(data, "browsers"))}
        ${list("Systems", rows(data, "systems"))}
        ${list("Memory class", rows(data, "tiers"), (r) => esc(tierName(r.label)))}
        ${list("Browser languages", rows(data, "languages"))}
        ${list("Song lengths", rows(data, "lengths"), (r) => esc(lengthName(r.label)), undefined, "events", "songs")}
        ${list("Vocal languages", rows(data, "vocalLanguages"), undefined, undefined, "events", "songs")}
        ${list("Where songs started", rows(data, "sources"), (r) => esc(({ form: "Make my song", again: "Make another version" } as Record<string, string>)[String(r.label)] ?? r.label), undefined, "events", "songs")}
        ${list("Download formats", rows(data, "formats"), (r) => esc(String(r.label).toUpperCase()), undefined, "events", "downloads")}
        <section class="panel wide">
          <h2>People <span class="sub">anonymous; most active first</span></h2>
          ${table(
            rows(data, "topVisitors"),
            [
              ["Visitor", (r) => `<button class="link" data-visitor="${esc(r.visitor)}">${esc(String(r.visitor).slice(0, 6))}</button>`, true],
              ["Place", (r) => `${flag(r.country)} ${esc([r.city, countryName(r.country)].filter(Boolean).join(", "))}`, true],
              ["Browser", (r) => `${r.browser ?? ""} on ${r.os ?? ""}`],
              ["Views", (r) => fmt(r.views)],
              ["Songs", (r) => fmt(r.songs)],
              ["Downloads", (r) => fmt(r.downloads)],
              ["Last seen", (r) => ago(num(r.last))],
            ],
          )}
        </section>
      </div>
    </details>
    <p class="foot">Activity updates every 15 seconds, totals every minute. Last: ${new Date(data.generatedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}.</p>`;

  for (const button of dash.querySelectorAll<HTMLButtonElement>("[data-visitor]")) {
    button.addEventListener("click", () => {
      eventFilter = { ...eventFilter, visitor: button.dataset.visitor };
      void feed(true);
      document.getElementById("activity")!.scrollIntoView({ behavior: "smooth" });
    });
  }
  document.getElementById("type-filter")!.addEventListener("change", (e) => {
    eventFilter = { ...eventFilter, type: (e.target as HTMLSelectElement).value || undefined };
    void feed(true);
  });
  document.getElementById("more")!.addEventListener("click", () => void feed(false));
  const own = document.getElementById("own") as HTMLDetailsElement;
  own.addEventListener("toggle", () => {
    if (own.open) void ownFeed();
  });
  wireTips(dash);
  void feed(true);
}

const EVENT_NAMES: Record<string, string> = {
  view: "Opened the site",
  gpu: "Graphics check",
  make: "Pressed Make",
  setup_start: "Setup started",
  setup_done: "Setup finished",
  done: "Song made",
  fail: "Song failed",
  cancel: "Cancelled",
  play: "Played a song",
  download: "Downloaded",
  example: "Tried an example",
  delete_cache: "Deleted the AI",
  theme: "Switched theme",
  show_more: "Showed more songs",
  plan: "Strict switch",
  words: "Lyrics followed",
  waitlist: "Joined waitlist",
  share: "Shared",
  rename: "Renamed",
  edit: "Edit",
  crumb: "Phone progress",
  crash: "Crashed",
};

const cleanGpu = (label: unknown) =>
  String(label ?? "Unknown")
    .replace(/^ANGLE \(([^,]+), /, "")
    .replace(/^ANGLE Metal Renderer: /, "")
    .replace(/\s*\(0x[0-9a-f]+\)/i, "")
    .replace(/\s*(Direct3D.*|OpenGL.*|Vulkan.*|, Unspecified Version\))$/i, "")
    .replace(/\)$/, "")
    .replace(/^(NVIDIA|AMD|Intel)\s+\1/i, "$1") || "Unknown";
const tierName = (label: unknown) =>
  ({ max: "16 GB+ (keeps everything loaded)", high: "8 GB+", mid: "6 GB+", low: "Small or shared" } as Record<string, string>)[String(label)] ??
  String(label);
const lengthName = (value: unknown) => {
  const s = num(value);
  return s >= 60 ? `${s / 60} min` : `${s} s`;
};

// One short label per event, for the visit cards
function step(r: Row): [string, string] {
  let props: Record<string, unknown> = {};
  try {
    props = r.props ? JSON.parse(String(r.props)) : {};
  } catch {
    /* ignore */
  }
  const secs = (ms: unknown) => {
    const s = num(ms) / 1000;
    return s < 60 ? `${s < 10 ? s.toFixed(1) : Math.round(s)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
  };
  const style = props.style ? ` “${String(props.style).slice(0, 40)}”` : "";
  switch (r.type) {
    case "view": return ["", r.referrer ? `Opened from ${r.referrer}` : "Opened the site"];
    case "gpu": return props.ok ? ["ok", `Can make songs${props.renderer ? ` · ${cleanGpu(props.renderer)}` : ""}${props.phone ? " · phone" : ""}`] : ["bad", `Can't run: ${props.reason ?? "unknown"}`];
    case "make": return ["act", `Make ${lengthName(props.seconds)}${props.instrumental ? " instrumental" : ""}${style}`];
    case "setup_start": return ["", "AI download started"];
    case "setup_done": return ["ok", `AI downloaded (${props.mb} MB in ${props.sec} s)`];
    case "done": return ["ok", `Song ready in ${secs(props.ms)}${props.firstRun ? " incl. download" : ""}`];
    case "fail": return ["bad", `Failed: ${String(props.message ?? "").slice(0, 80)}`];
    case "cancel": return ["", "Cancelled"];
    case "play": return ["", "Played"];
    case "download": return ["ok", `Downloaded ${String(props.format ?? "").toUpperCase()}`];
    case "example": return ["", "Tried an example"];
    case "delete_cache": return ["", "Deleted the AI"];
    case "theme": return ["", `Theme: ${props.to}`];
    case "plan": return ["", `Strict ${props.on ? "on" : "off"}`];
    case "words": return ["", "Lyrics followed"];
    case "waitlist": return ["ok", "Joined the waitlist"];
    case "share": return ["", "Shared"];
    case "rename": return ["", "Renamed a song"];
    case "edit": return ["", "Edit"];
    case "crumb": return ["", `${props.stage}${props.mb ? ` · ${props.mb} MB` : ""}${props.t ? ` · ${props.t} s` : ""}`];
    case "crash": return ["bad", `Page died at ${props.stage} (${props.mb} MB downloaded)`];
    default: return ["", String(r.type)];
  }
}

interface Visit {
  visitor: string;
  first: Row;
  newest: number;
  oldest: number;
  events: Row[];
}

// Events (newest first) into visits: same visitor, no gap longer than 30 minutes
function visitsOf(list: Row[]): Visit[] {
  const visits: Visit[] = [];
  const open = new Map<string, Visit>();
  for (const r of list) {
    const who = String(r.visitor);
    const ts = num(r.ts);
    let visit = open.get(who);
    if (!visit || visit.oldest - ts > 30 * 60_000) {
      visit = { visitor: who, first: r, newest: ts, oldest: ts, events: [] };
      open.set(who, visit);
      visits.push(visit);
    }
    visit.events.push(r);
    visit.oldest = ts;
  }
  return visits;
}

// Cloud servers, software graphics and iPhones without any web graphics are link checkers and bots
function isBotVisit(visit: Visit) {
  return visit.events.some((e) => {
    let p: Record<string, unknown> = {};
    try {
      p = e.props ? JSON.parse(String(e.props)) : {};
    } catch {
      /* ignore */
    }
    const renderer = String(p.renderer ?? "");
    if (p.dc) return true;
    // Software graphics is how automated browsers look; Windows with no driver is more likely a real remote desktop
    if (/SwiftShader|llvmpipe|softpipe/i.test(renderer)) return true;
    // A browser lying about what it is: "Linux" with a Windows driver, an "iPhone" without Apple graphics
    if (e.os === "Linux" && /Direct3D/i.test(renderer)) return true;
    if (e.os === "iOS" && renderer && !/Apple/i.test(renderer)) return true;
    return e.type === "gpu" && p.ok === false && p.webgl === false && (e.os === "iOS" || e.os === "Linux");
  });
}
let showBots = false;

function visitCard(visit: Visit, filterable: boolean) {
  const r = visit.first;
  const li = document.createElement("li");
  li.className = "visit";
  const steps: [string, string, number][] = [];
  for (const e of [...visit.events].reverse()) {
    const [kind, text] = step(e);
    const last = steps[steps.length - 1];
    if (last && last[1] === text) last[2] += 1;
    else steps.push([kind, text, 1]);
  }
  const place = [r.city, countryName(r.country)].filter(Boolean).join(", ");
  const span = visit.newest - visit.oldest;
  li.innerHTML = `
    <div class="visit-head">
      <span class="visit-place">${flag(r.country)} ${esc(place || "Unknown place")}</span>
      <span class="visit-meta">${esc(r.browser ?? "")} · ${esc(r.os ?? "")} · ${esc(r.device ?? "")}${
        filterable ? ` · <button class="link" data-v="${esc(visit.visitor)}">${esc(visit.visitor.slice(0, 6))}</button>` : ""
      }</span>
      <span class="when" title="${new Date(visit.newest).toLocaleString("en-GB")}">${ago(visit.newest)}${span > 60_000 ? ` · ${Math.round(span / 60_000)} min visit` : ""}</span>
    </div>
    <ol class="steps">${(steps.length > 18 ? [...steps.slice(0, 3), ["more", `… ${steps.length - 15} more`, 1] as [string, string, number], ...steps.slice(-12)] : steps)
      .map(([kind, text, n]) => `<li class="step ${kind}">${esc(text)}${n > 1 ? ` <b>×${n}</b>` : ""}</li>`)
      .join("")}</ol>`;
  li.querySelector<HTMLButtonElement>("[data-v]")?.addEventListener("click", () => {
    eventFilter = { ...eventFilter, visitor: visit.visitor };
    void feed(true);
  });
  return li;
}

let oldest = 0;
let paging = false;
let shown: Row[] = [];
async function feed(reset: boolean) {
  if (reset) {
    oldest = 0;
    paging = false;
  } else paging = true;
  const q = new URLSearchParams();
  if (oldest) q.set("before", String(oldest));
  if (eventFilter.type) q.set("type", eventFilter.type);
  if (eventFilter.visitor) q.set("visitor", eventFilter.visitor);
  const res = await api(`events?${q}`);
  if (!res.ok) return;
  const list = (await res.json()) as Row[];
  const el = document.getElementById("feed");
  if (!el) return;
  shown = reset ? list : [...shown, ...list];
  const vf = document.getElementById("visitor-filter")!;
  vf.innerHTML = eventFilter.visitor
    ? `Visitor ${esc(eventFilter.visitor.slice(0, 6))} <button class="link" id="clear-visitor">show everyone</button>`
    : "";
  document.getElementById("clear-visitor")?.addEventListener("click", () => {
    eventFilter = { ...eventFilter, visitor: undefined };
    void feed(true);
  });
  const all = visitsOf(shown);
  const bots = all.filter(isBotVisit);
  const people = showBots ? all : all.filter((v) => !bots.includes(v));
  const cards = people.map((visit) => {
    const li = visitCard(visit, true);
    if (bots.includes(visit)) li.classList.add("bot");
    return li;
  });
  if (bots.length) {
    const toggle = document.createElement("li");
    toggle.className = "empty";
    toggle.innerHTML = `${bots.length} likely bot visit${bots.length === 1 ? "" : "s"} ${showBots ? "shown (faded)" : "hidden"} · <button class="link" id="toggle-bots">${showBots ? "hide them" : "show them"}</button>`;
    toggle.querySelector("button")!.addEventListener("click", () => {
      showBots = !showBots;
      void feed(true);
    });
    cards.push(toggle);
  }
  el.replaceChildren(...cards);
  if (list.length) oldest = num(list[list.length - 1]!.ts);
  document.getElementById("more")!.hidden = list.length < 100;
  if (!shown.length) el.innerHTML = `<li class="empty">Nothing yet. Visits show up here as they happen.</li>`;
}

async function ownFeed() {
  const el = document.getElementById("own-feed");
  if (!el) return;
  const res = await api("own");
  if (!res.ok) return;
  const list = (await res.json()) as Row[];
  el.replaceChildren(...visitsOf(list).map((visit) => visitCard(visit, false)));
  if (!list.length) el.innerHTML = `<li class="empty">Nothing from your devices yet. Open the site on your phone with ?me at the end of the address to mark it as yours.</li>`;
}

// ---------- small charts, all single-series ----------

function spark(daily: Row[], key: string, label: string) {
  const total = daily.reduce((s, r) => s + num(r[key]), 0);
  if (!daily.length) return `<figure class="spark"><figcaption>${label} <b>0</b></figcaption><p class="empty">No data yet</p></figure>`;
  const W = 300;
  const H = 90;
  const max = Math.max(1, ...daily.map((r) => num(r[key])));
  const gap = 2;
  const bw = Math.max(2, (W - gap * (daily.length - 1)) / daily.length);
  const bars = daily
    .map((r, i) => {
      const v = num(r[key]);
      const h = v === 0 ? 0 : Math.max(2, (v / max) * (H - 4));
      const x = i * (bw + gap);
      const day = new Date(`${r.day}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
      return `<g data-tip="${esc(`${day}: ${fmt(v)} ${label.toLowerCase()}`)}"><rect class="hit" x="${x}" y="0" width="${bw + gap}" height="${H}"/>${
        h ? `<path class="bar" d="${roundedTop(x, H - h, bw, h, Math.min(4, bw / 2))}"/>` : ""
      }</g>`;
    })
    .join("");
  const first = new Date(`${daily[0]!.day}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const last = new Date(`${daily[daily.length - 1]!.day}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return `<figure class="spark"><figcaption>${label} <b>${fmt(total)}</b></figcaption>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${label} per day">${bars}<line class="base" x1="0" x2="${W}" y1="${H}" y2="${H}"/></svg>
    <div class="axis"><span>${first}</span><span>peak ${fmt(max)}/day</span><span>${last}</span></div></figure>`;
}

function roundedTop(x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

function hours(list: Row[]) {
  const counts = Array.from({ length: 24 }, (_, h) => num(list.find((r) => num(r.hour) === h)?.visitors));
  const max = Math.max(1, ...counts);
  return `<div class="hours">${counts
    .map(
      (v, h) =>
        `<div class="hour" data-tip="${String(h).padStart(2, "0")}:00 – ${fmt(v)} visitors"><i style="height:${v ? Math.max(4, (v / max) * 100) : 0}%"></i></div>`,
    )
    .join("")}</div><div class="axis"><span>00</span><span>06</span><span>12</span><span>18</span><span>23</span></div>`;
}

function funnel(f: Row) {
  const steps: [string, string][] = [
    ["visited", "Visited"],
    ["canRun", "Computer can run it"],
    ["tried", "Pressed Make"],
    ["made", "Got a song"],
    ["downloaded", "Downloaded"],
  ];
  const top = Math.max(1, num(f.visited));
  return `<ol class="funnel">${steps
    .map(([key, label], i) => {
      const v = num(f[key]);
      const prev = i ? num(f[steps[i - 1]![0]]) : v;
      const keep = i && prev ? ` <span class="sub">${Math.round((v / prev) * 100)}% of previous</span>` : "";
      return `<li><span class="f-label">${label}</span><span class="f-bar"><i style="width:${(v / top) * 100}%"></i></span><span class="f-value">${fmt(v)}${keep}</span></li>`;
    })
    .join("")}</ol>`;
}

function list(
  title: string,
  items: Row[],
  label: (r: Row) => string = (r) => esc(r.label),
  empty = "No data yet",
  field: "visitors" | "events" = "visitors",
  unit = "visitors",
) {
  const max = Math.max(1, ...items.map((r) => num(r[field])));
  return `<section class="panel">
    <h2>${title}</h2>
    ${
      items.length
        ? `<ol class="bars">${items
            .map(
              (r) => `<li data-tip="${esc(`${fmt(r[field])} ${unit}`)}">
                <span class="b-fill" style="width:${(num(r[field]) / max) * 100}%"></span>
                <span class="b-label">${label(r)}</span><span class="b-value">${fmt(r[field])}</span></li>`,
            )
            .join("")}</ol>`
        : `<p class="empty">${empty}</p>`
    }
  </section>`;
}

function table(items: Row[], columns: [string, (r: Row) => string, boolean?][]) {
  if (!items.length) return `<p class="empty">No data yet</p>`;
  return `<div class="table-wrap"><table><thead><tr>${columns.map(([h]) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${items
    .map((r) => `<tr>${columns.map(([, cell, html]) => `<td>${html ? cell(r) : esc(cell(r))}</td>`).join("")}</tr>`)
    .join("")}</tbody></table></div>`;
}

function wireTips(root: HTMLElement) {
  const tip = document.getElementById("tip")!;
  root.addEventListener("pointermove", (e) => {
    const target = (e.target as Element).closest<HTMLElement | SVGElement>("[data-tip]");
    if (!target) {
      tip.hidden = true;
      return;
    }
    tip.textContent = target.getAttribute("data-tip");
    tip.hidden = false;
    const x = Math.min(window.innerWidth - tip.offsetWidth - 8, e.clientX + 12);
    tip.style.transform = `translate(${x}px, ${e.clientY - tip.offsetHeight - 10}px)`;
  });
  root.addEventListener("pointerleave", () => (tip.hidden = true));
}

void start();
