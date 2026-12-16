// Anonymous usage events for the site owner's stats page. No cookies, no
// identifiers stored in the browser; the server only keeps a hashed visitor.
type Props = Record<string, string | number | boolean | undefined>;

const ENDPOINT = "/api/e";
const enabled = location.hostname === "freeaimusicmaker.com" || location.hostname === "www.freeaimusicmaker.com";

// The site owner's own devices are marked once (by opening the site with ?me,
// or by signing in to the stats page) and never counted in the stats.
const OWN_KEY = "songgen:own";
try {
  const url = new URL(location.href);
  if (url.searchParams.has("me")) {
    localStorage.setItem(OWN_KEY, "1");
    url.searchParams.delete("me");
    history.replaceState(null, "", url);
  }
} catch {
  /* storage blocked */
}
export function markOwnDevice() {
  try {
    localStorage.setItem(OWN_KEY, "1");
  } catch {
    /* storage blocked */
  }
}
const isOwn = () => {
  try {
    return localStorage.getItem(OWN_KEY) === "1";
  } catch {
    return false;
  }
};

export function track(type: string, props: Props = {}) {
  if (!enabled) return;
  const clean: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(props)) if (value !== undefined) clean[key] = value;
  if (isOwn()) clean.own = true;
  const body = JSON.stringify({ t: type, p: clean, r: type === "view" ? document.referrer : undefined });
  try {
    // sendBeacon survives the page closing; fetch keepalive is the fallback
    if (!navigator.sendBeacon?.(ENDPOINT, new Blob([body], { type: "text/plain" }))) {
      void fetch(ENDPOINT, { method: "POST", body, keepalive: true }).catch(() => undefined);
    }
  } catch {
    /* stats are never worth breaking the page for */
  }
}
