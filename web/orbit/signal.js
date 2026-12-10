// Signal from here: average downlink path loss for a satellite at a given
// elevation and slant range, by the 3GPP TR 38.811 model.
// The elevation-dependent terms (gas, scintillation, clutter, line-of-sight odds)
// come from web/data/signal-table.json, built in CI by OpenNTN on NVIDIA Sionna
// (tools/signal/build_signal_table.py). Free-space loss is computed here from the
// real slant range, so each satellite's own altitude counts. Pure, no DOM.

export const MIN_EL_DEG = 10; // TR 38.811 tables start at 10 deg
const R_EARTH_KM = 6371; // TR 38.811 eq. (6.6-3)

/** Slant range (km) to a satellite at height hKm seen at elevation elDeg, TR 38.811 eq. (6.6-3). */
export function slantRangeKm(hKm, elDeg) {
  const s = Math.sin((elDeg * Math.PI) / 180);
  return Math.sqrt(R_EARTH_KM ** 2 * s * s + hKm * hKm + 2 * hKm * R_EARTH_KM) - R_EARTH_KM * s;
}

/** Free-space path loss (dB), TR 38.811 eq. (6.6-2): 32.45 + 20 log10(f GHz) + 20 log10(d m). */
export function fsplDb(rangeKm, freqHz) {
  return 32.45 + 20 * Math.log10(freqHz / 1e9) + 20 * Math.log10(rangeKm * 1000);
}

const lerp = (a, b, t) => a + (b - a) * t;
const rowOf = (table, el) => table.rows[Math.min(table.rows.length - 1, Math.max(0, el - MIN_EL_DEG))];

/**
 * Table values at an elevation, or null below 10 deg. TR 38.811 tabulates clutter,
 * LoS probability and scintillation only every 10 deg (OpenNTN snaps to the nearest
 * one), so those are interpolated linearly between the 10 deg anchors; a step of
 * ~4 dB across 0.2 deg would otherwise flip the strongest link and stair-step the chart.
 * Gas loss is smooth per degree and is interpolated between whole-degree rows.
 */
export function rowAt(table, elDeg) {
  if (!table?.rows?.length || !Number.isFinite(elDeg) || elDeg < MIN_EL_DEG) return null;
  const el = Math.min(90, elDeg);
  const lo = Math.min(80, Math.floor(el / 10) * 10), a = rowOf(table, lo), b = rowOf(table, lo + 10);
  const t = (el - lo) / 10;
  const g0 = rowOf(table, Math.floor(el)), g1 = rowOf(table, Math.ceil(el));
  if (!a || !b || !g0 || !g1) return null;
  return {
    el, gasDb: lerp(g0.gasDb, g1.gasDb, el - Math.floor(el)),
    scintDb: lerp(a.scintDb, b.scintDb, t), clutterDb: lerp(a.clutterDb, b.clutterDb, t), pLos: lerp(a.pLos, b.pLos, t),
  };
}

/**
 * Loss breakdown (dB) or null below 10 deg. `clutterDb` is the clutter of a blocked
 * (NLOS) link; `avgClutterDb` weights it by the chance of being blocked, and
 * `totalDb` is the average loss: FSPL + gas + scintillation + avgClutter.
 */
export function linkLoss(table, elDeg, rangeKm) {
  const r = rowAt(table, elDeg);
  if (!r || !Number.isFinite(rangeKm) || rangeKm <= 0) return null;
  const fspl = fsplDb(rangeKm, table.freqHz);
  const avgClutter = (1 - r.pLos) * r.clutterDb;
  return {
    elDeg, rangeKm, fsplDb: fspl, gasDb: r.gasDb, scintDb: r.scintDb,
    clutterDb: r.clutterDb, pLos: r.pLos, avgClutterDb: avgClutter,
    totalDb: fspl + r.gasDb + r.scintDb + avgClutter,
  };
}

/** Best and worst average loss at the table's reference height: overhead (90 deg) and 10 deg up. */
export function lossBounds(table) {
  if (!(table?.refHeightKm > 0)) return null;
  const at = (el) => linkLoss(table, el, slantRangeKm(table.refHeightKm, el))?.totalDb;
  const best = at(90), worst = at(MIN_EL_DEG);
  return Number.isFinite(best) && Number.isFinite(worst) && worst > best ? { best, worst } : null;
}

/** 0 (as weak as a 10 deg link) .. 1 (as strong as straight overhead), clamped. */
export function quality(totalDb, bounds) {
  const q = (bounds.worst - totalDb) / (bounds.worst - bounds.best);
  return Math.min(1, Math.max(0, q));
}

/**
 * Per-satellite quality for one sweep. positions: ECI km (n*3); obs: observer ECI km
 * {x,y,z}; up: unit up vector in ECI; include(i) picks the satellites that get a signal.
 * Writes out[i] = quality, or -1 for satellites below 10 deg or not included. Returns
 * the index of the strongest, or -1.
 */
export function signalSweep(positions, n, obs, up, include, table, bounds, out) {
  let best = -1, bestQ = -1;
  for (let i = 0; i < n; i++) {
    out[i] = -1;
    if (!include(i)) continue;
    const dx = positions[3 * i] - obs.x, dy = positions[3 * i + 1] - obs.y, dz = positions[3 * i + 2] - obs.z;
    const range = Math.hypot(dx, dy, dz);
    if (!(range > 0)) continue;
    const elDeg = (Math.asin((dx * up.x + dy * up.y + dz * up.z) / range) * 180) / Math.PI;
    const l = linkLoss(table, elDeg, range);
    if (!l) continue;
    const q = quality(l.totalDb, bounds);
    out[i] = q;
    if (q > bestQ) { bestQ = q; best = i; }
  }
  return best;
}

/**
 * Card summary for one pass profile [[tMs, elDeg, rangeKm], ...] (samples at or above 10 deg).
 * Returns null when there is nothing to show.
 */
export function passSignal(table, profile) {
  if (!table || !Array.isArray(profile)) return null;
  const pts = profile.map(([t, el, range]) => ({ t, l: linkLoss(table, el, range) })).filter((p) => p.l);
  if (!pts.length) return null;
  const best = pts.reduce((a, b) => (b.l.totalDb < a.l.totalDb ? b : a));
  const worst = pts.reduce((a, b) => (b.l.totalDb > a.l.totalDb ? b : a));
  return { points: pts.map((p) => ({ t: p.t, db: p.l.totalDb })), best, worst };
}
