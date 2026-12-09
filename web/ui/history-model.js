// Data-to-model for the line history block (AWS backend data). Pure: no DOM.
import { formatLocalDate, formatLocalTime } from "./format.js";

const LABELS = { leo: "Amazon Leo", starlink: "Starlink" };
const EVENT_TEXT = {
  arrived: "entered the catalog",
  reachedStation: "reached its operating shell",
  startedDescent: "started descending",
  decayed: "re-entered",
  leftCatalog: "left the catalog",
};

const when = (iso) => `${formatLocalDate(iso)} ${formatLocalTime(iso)}`;

/** Polyline points for a series in a W x H box; null when there are fewer than 2 values. */
export function sparkPath(values, W = 240, H = 40) {
  const v = values.filter(Number.isFinite);
  if (v.length < 2) return null;
  const min = Math.min(...v), max = Math.max(...v), span = max - min || 1;
  return v.map((x, i) => `${((i / (v.length - 1)) * W).toFixed(1)},${(H - 2 - ((x - min) / span) * (H - 4)).toFixed(1)}`).join(" ");
}

export function constellationHistory(key, { points = [], events = [] } = {}) {
  const pts = [...points].sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const latest = pts.at(-1);
  const first = pts[0];
  return {
    key,
    label: LABELS[key] || key,
    count: pts.length,
    since: first ? `Recorded every 6 hours since ${formatLocalDate(first.at)}` : "No snapshots recorded yet",
    latest: latest
      ? `Latest snapshot ${when(latest.at)} Pacific: ${latest.inOrbit.toLocaleString("en-US")} in orbit, ${latest.raising.toLocaleString("en-US")} raising`
      : null,
    raising: sparkPath(pts.map((p) => p.raising)),
    inOrbit: sparkPath(pts.map((p) => p.inOrbit)),
    range: pts.length >= 2 ? `${formatLocalDate(first.at)} to ${formatLocalDate(latest.at)}` : null,
    events: events.map((e) => `${when(e.at)}: ${e.name} ${EVENT_TEXT[e.type] || e.type}`),
  };
}

/** Whole-block model, or null when the backend was unreachable. */
export function historyModel(data) {
  if (!data) return null;
  return ["leo", "starlink"].filter((k) => data[k]).map((k) => constellationHistory(k, data[k]));
}
