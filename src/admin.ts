// Site owner's stats page: passkey sign-in, then a dashboard of usage.
import "@fontsource-variable/bricolage-grotesque/opsz.css";
import "@fontsource-variable/instrument-sans";
import "./admin.css";
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";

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
  app.innerHTML = `
    <header class="top">
      <a class="brand" href="/"><img src="/favicon.svg" alt="" width="28" height="28" />Site stats</a>
      <div class="ranges" role="tablist">${RANGES.map(
        ([d, label]) => `<button role="tab" data-days="${d}" aria-selected="${d === days}">${label}</button>`,
      ).join("")}</div>
      <span class="live" id="live"></span>
      <button class="ghost" id="add-key" title="Save a passkey on another device">Add device</button>
      <button class="ghost" id="logout">Sign out</button>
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
  await load();
  window.clearInterval(refreshTimer);
  refreshTimer = window.setInterval(() => {
    if (!document.hidden) void load(true);
  }, 60_000);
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
}

const rows = (data: Stats, key: string) => (data[key] as Row[]) ?? [];
async function loadWaitlist() {
  const body = document.getElementById("waitlist-body");
  if (!body) return;
  try {
    const response = await fetch("/api/admin/waitlist");
    const list = (await response.json()) as { email: string; created: number; country: string | null; source: string | null }[];
    document.getElementById("waitlist-count")!.textContent = `${fmt(list.length)} ${list.length === 1 ? "email" : "emails"}`;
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

  const tiles: [string, number, number, string?][] = [
    ["Visitors", visitors, prevVisitors, returning ? `${fmt(returning)} came back on another day` : ""],
    ["Page views", t("view"), p("view")],
    ["Songs made", made, p("done"), `by ${fmt(t("done", "visitors"))} people`],
    ["Downloads", t("download"), p("download"), `by ${fmt(t("download", "visitors"))} people`],
    ["Songs played", t("play"), p("play")],
    ["Setups finished", num(setup.finished), p("setup_done"), setup.avgSeconds ? `avg ${fmt(setup.avgSeconds)} s at ${setup.avgMbps} MB/s` : ""],
  ];

  const dash = document.getElementById("dash")!;
  dash.innerHTML = `
    <section class="tiles">
      ${tiles
        .map(
          ([label, value, before, note]) => `
        <div class="tile">
          <p class="tile-label">${label}</p>
          <p class="tile-value">${fmt(value)} ${compare ? change(value, before) : ""}</p>
          ${note ? `<p class="tile-note">${esc(note)}</p>` : ""}
        </div>`,
        )
        .join("")}
      <div class="tile">
        <p class="tile-label">Songs that worked</p>
        <p class="tile-value">${made + failed ? `${success}%` : "–"}</p>
        <p class="tile-note">${fmt(failed)} failed, ${fmt(t("cancel"))} cancelled</p>
      </div>
    </section>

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
      <h2>Busiest hours <span class="sub">your time, by visitors</span></h2>
      ${hours(rows(data, "hours"))}
    </section>

    ${list("Countries", rows(data, "countries"), (r) => `${flag(r.label)} ${esc(countryName(r.label))}`)}
    ${list("Cities", rows(data, "cities"), (r) => `${flag(String(r.label).slice(-2))} ${esc(String(r.label).slice(0, -4))}`)}
    ${list("Where they came from", rows(data, "referrers"), (r) => (r.label === "Unknown" ? "Direct or hidden" : esc(r.label)))}
    ${list("Browsers", rows(data, "browsers"))}
    ${list("Systems", rows(data, "systems"))}
    ${list("Devices", rows(data, "devices"))}
    ${list("Graphics cards", rows(data, "gpus"), (r) => esc(cleanGpu(r.label)))}
    ${list("Memory class", rows(data, "tiers"), (r) => esc(tierName(r.label)))}
    ${list("Why it couldn't run", rows(data, "unsupported"), undefined, "Nobody blocked yet")}
    ${list("Browser languages", rows(data, "languages"))}
    ${list("Song lengths made", rows(data, "lengths"), (r) => esc(lengthName(r.label)), undefined, "events", "songs")}
    ${list("Vocal languages", rows(data, "vocalLanguages"), undefined, undefined, "events", "songs")}
    ${list("Styles people typed", rows(data, "styles"), undefined, undefined, "events", "times")}
    ${list("Where songs started", rows(data, "sources"), (r) => esc(({ form: "Make my song", again: "Make another version" } as Record<string, string>)[String(r.label)] ?? r.label), undefined, "events", "songs")}
    ${list("Download formats", rows(data, "formats"), (r) => esc(String(r.label).toUpperCase()), undefined, "events", "downloads")}
    ${list("Errors", rows(data, "errors"), undefined, "No errors", "events", "times")}

    <section class="panel">
      <h2>Speed by song length</h2>
      ${table(rows(data, "speed"), [
        ["Length", (r) => lengthName(r.seconds)],
        ["Songs", (r) => fmt(r.songs)],
        ["Average", (r) => (r.avgSeconds == null ? "–" : `${r.avgSeconds} s`)],
        ["Without setup", (r) => (r.warmAvg == null ? "–" : `${r.warmAvg} s`)],
        ["Fastest", (r) => (r.fastest == null ? "–" : `${r.fastest} s`)],
      ])}
    </section>

    <section class="panel">
      <h2>Speed by graphics card <span class="sub">seconds per minute of song</span></h2>
      ${table(rows(data, "speedByGpu"), [
        ["Card", (r) => cleanGpu(r.label)],
        ["Songs", (r) => fmt(r.songs)],
        ["Per minute", (r) => (r.perMinute == null ? "–" : `${r.perMinute} s`)],
      ])}
    </section>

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

    <section class="panel wide" id="waitlist">
      <h2>Premium waitlist <span class="sub" id="waitlist-count"></span></h2>
      <div id="waitlist-body"><p class="sub">Loading…</p></div>
    </section>

    <section class="panel wide" id="activity">
      <h2>Live activity</h2>
      <div class="filters">
        <select id="type-filter" aria-label="Show only">
          <option value="">Everything</option>
          ${Object.entries(EVENT_NAMES)
            .map(([value, label]) => `<option value="${value}" ${eventFilter.type === value ? "selected" : ""}>${label}</option>`)
            .join("")}
        </select>
        <span id="visitor-filter"></span>
      </div>
      <ol class="feed" id="feed"></ol>
      <button class="ghost more" id="more">Older</button>
    </section>
    <p class="foot">Updated ${new Date(data.generatedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}. Refreshes every minute.</p>`;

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

function describe(r: Row): string {
  let props: Record<string, unknown> = {};
  try {
    props = r.props ? JSON.parse(String(r.props)) : {};
  } catch {
    /* ignore */
  }
  const parts: string[] = [];
  switch (r.type) {
    case "view":
      if (r.referrer) parts.push(`from ${r.referrer}`);
      break;
    case "gpu":
      parts.push(props.ok ? "can make songs" : `blocked: ${props.reason ?? "unknown"}`);
      if (props.renderer) parts.push(cleanGpu(props.renderer));
      break;
    case "make":
      parts.push(lengthName(props.seconds));
      if (props.instrumental) parts.push("instrumental");
      if (props.style) parts.push(`“${props.style}”`);
      break;
    case "done":
      parts.push(`${lengthName(props.seconds)} in ${(num(props.ms) / 1000).toFixed(1)} s`);
      if (props.firstRun) parts.push("with setup");
      break;
    case "fail":
      parts.push(String(props.message ?? ""));
      break;
    case "download":
      parts.push(String(props.format ?? "").toUpperCase());
      break;
    case "setup_done":
      parts.push(`${props.mb} MB in ${props.sec} s (${props.mbps} MB/s)`);
      break;
    case "theme":
      parts.push(`to ${props.to}`);
      break;
  }
  return parts.map(esc).join(" · ");
}

let oldest = 0;
async function feed(reset: boolean) {
  if (reset) oldest = 0;
  const q = new URLSearchParams();
  if (oldest) q.set("before", String(oldest));
  if (eventFilter.type) q.set("type", eventFilter.type);
  if (eventFilter.visitor) q.set("visitor", eventFilter.visitor);
  const res = await api(`events?${q}`);
  if (!res.ok) return;
  const list = (await res.json()) as Row[];
  const el = document.getElementById("feed");
  if (!el) return;
  if (reset) el.innerHTML = "";
  const vf = document.getElementById("visitor-filter")!;
  vf.innerHTML = eventFilter.visitor
    ? `Visitor ${esc(eventFilter.visitor.slice(0, 6))} <button class="link" id="clear-visitor">show everyone</button>`
    : "";
  document.getElementById("clear-visitor")?.addEventListener("click", () => {
    eventFilter = { ...eventFilter, visitor: undefined };
    void feed(true);
  });
  for (const r of list) {
    const li = document.createElement("li");
    li.innerHTML = `
      <span class="when" title="${new Date(num(r.ts)).toLocaleString("en-GB")}">${ago(num(r.ts))}</span>
      <span class="what ev-${esc(r.type)}">${esc(EVENT_NAMES[String(r.type)] ?? r.type)}</span>
      <span class="detail">${describe(r)}</span>
      <span class="who"><button class="link" data-v="${esc(r.visitor)}">${esc(String(r.visitor).slice(0, 6))}</button>
        ${flag(r.country)} ${esc(r.city ?? countryName(r.country))} · ${esc(r.browser)} · ${esc(r.device)}</span>`;
    li.querySelector<HTMLButtonElement>("[data-v]")!.addEventListener("click", () => {
      eventFilter = { ...eventFilter, visitor: String(r.visitor) };
      void feed(true);
    });
    el.append(li);
  }
  if (list.length) oldest = num(list[list.length - 1]!.ts);
  document.getElementById("more")!.hidden = list.length < 100;
  if (reset && !list.length) el.innerHTML = `<li class="empty">Nothing yet.</li>`;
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
