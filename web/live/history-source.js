// Line history from the Overhead AWS backend (infra/): one snapshot per constellation
// every 6 h since 2026-12-09, plus the line events between runs. Optional data: the
// site works without it, so this never throws and returns null on any failure.

export const API_BASE = "https://vlsz5ghtbc.execute-api.us-west-2.amazonaws.com";
export const HISTORY_KEYS = ["leo", "starlink"];

async function getJson(url, fetchImpl, timeoutMs) {
  const res = await fetchImpl(url, { mode: "cors", signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return res.json();
}

/** { leo: { points, events }, starlink: {...} } or null when the API is unreachable. */
export async function fetchHistory({ fetchImpl = globalThis.fetch, base = API_BASE, days = 90, limit = 8, timeoutMs = 8000 } = {}) {
  try {
    const out = {};
    await Promise.all(HISTORY_KEYS.map(async (key) => {
      const [line, ev] = await Promise.all([
        getJson(`${base}/v1/line/${key}?days=${days}`, fetchImpl, timeoutMs),
        getJson(`${base}/v1/events/${key}?limit=${limit}`, fetchImpl, timeoutMs),
      ]);
      out[key] = { points: Array.isArray(line.points) ? line.points : [], events: Array.isArray(ev.events) ? ev.events : [] };
    }));
    return out;
  } catch (e) {
    console.warn("line history unavailable:", e.message);
    return null;
  }
}
