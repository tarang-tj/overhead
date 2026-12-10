// Pure text and chart models for the signal look: the Look Up "Signal from here"
// panel and the satellite card's pass chart. No DOM.
import { formatLocalTime } from "./format.js";
import { LABELS } from "./tonight-model.js";

export const MODEL_LINE = "3GPP TR 38.811 path loss, suburban, Ka-band downlink at 20 GHz, computed with NVIDIA Sionna and OpenNTN.";
export const CAVEAT = "An estimate of how much signal is lost on the way down, not a measured signal. Starlink dishes use Ku band, which this model does not cover; the Ka model shows the same geometry.";
export const LEGEND = "Brighter and bigger: less signal lost between that satellite and you. Dim: below 10 deg, where the model stops.";

const db = (x) => `${x.toFixed(1)} dB`;

/** Panel model from renderer.signalNow() and lossBounds(); null strongest shows the empty state. */
export function signalPanelModel(now, bounds) {
  if (!bounds) return { available: false, text: "Signal model unavailable." };
  if (!now) return { available: true, headline: "No Amazon Leo or Starlink satellite is 10 deg or more above the horizon right now.", meter: 0 };
  const label = LABELS[now.category] || now.category || "";
  const meter = Math.min(1, Math.max(0, (bounds.worst - now.totalDb) / (bounds.worst - bounds.best)));
  return {
    available: true,
    headline: `Strongest link now: ${now.name}${label ? ` (${label})` : ""}`,
    detail: `${Math.round(now.elDeg)} deg up, ${Math.round(now.rangeKm).toLocaleString("en-US")} km away, ${db(now.totalDb)} average path loss`,
    parts: `free space ${db(now.fsplDb)}, air ${db(now.gasDb + now.scintDb)}, buildings and trees ${db(now.avgClutterDb)} (${Math.round((1 - now.pLos) * 100)}% chance the path is blocked)`,
    meter,
  };
}

/**
 * Card model from passSignal(): one text row and chart points scaled to a w x h box,
 * stronger (lower loss) drawn higher. Null when there is no pass profile.
 */
export function cardSignalModel(sig, { w = 240, h = 56, pad = 4 } = {}) {
  if (!sig || sig.points.length < 2) return null;
  const t0 = sig.points[0].t, t1 = sig.points.at(-1).t;
  const lo = sig.best.l.totalDb, hi = sig.worst.l.totalDb, span = Math.max(0.5, hi - lo);
  const x = (t) => pad + ((t - t0) / Math.max(1, t1 - t0)) * (w - 2 * pad);
  const y = (d) => pad + ((d - lo) / span) * (h - 2 * pad);
  const path = sig.points.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.db).toFixed(1)}`).join(" ");
  return {
    text: `Strongest at ${formatLocalTime(new Date(sig.best.t).toISOString())}, ${Math.round(sig.best.l.elDeg)} deg up: ${db(lo)} average path loss, ${db(hi - lo)} less than its weakest moment in this pass`,
    path, best: { x: x(sig.best.t), y: y(lo) }, w, h,
    label: `Path loss across the pass, ${db(lo)} to ${db(hi)}`,
  };
}
