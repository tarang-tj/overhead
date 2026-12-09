// Pure line diffing: per-satellite stages for one run, and the events between two runs.
// Stage rules come from the site's own shared math (web/orbit/line-math.js) so the
// backend and the 3D page can never disagree about what "raising" means.
import { classifyStage } from "../../../web/orbit/line-math.js";
import { altitudeKm, isPayload } from "../../../tools/lib/line.mjs";
import type { LineEvent, LineKey, LineState, Stage } from "../shared/types.ts";

export interface GpRow { NORAD_CAT_ID: number; OBJECT_NAME?: string; MEAN_MOTION?: number }
export interface SatcatRow {
  NORAD_CAT_ID: number; OBJECT_TYPE?: string; LAUNCH_DATE?: string | null; DECAY_DATE?: string | null;
  APOGEE?: number; PERIGEE?: number;
}
export interface Shell { minKm: number; maxKm: number }

/** Stage of every satellite in the GP feed, using the shells buildConstellation found. */
export function stagesFor(gp: GpRow[], satcat: SatcatRow[], shells: Shell[], now: Date, generatedAt: string): LineState {
  const byId = new Map(satcat.filter(isPayload).map((r) => [r.NORAD_CAT_ID, r]));
  const stages: Record<string, Stage> = {};
  const names: Record<string, string> = {};
  for (const g of gp) {
    const row = byId.get(g.NORAD_CAT_ID);
    stages[g.NORAD_CAT_ID] = classifyStage(altitudeKm(g, row), shells, row?.LAUNCH_DATE, now) as Stage;
    names[g.NORAD_CAT_ID] = g.OBJECT_NAME ?? String(g.NORAD_CAT_ID);
  }
  return { generatedAt, stages, names };
}

/** Transitions worth an event; other moves (e.g. unknown -> onStation) are noise. */
const TRANSITIONS: Record<string, LineEvent["type"]> = {
  "raising>onStation": "reachedStation",
  "onStation>descending": "startedDescent",
};

/**
 * Events between the previous run and this one. The first run (no previous state)
 * is a baseline and emits nothing, otherwise every satellite would "arrive" at once.
 */
export function diffLine(key: LineKey, prev: LineState | null, curr: LineState, satcat: SatcatRow[]): LineEvent[] {
  if (!prev) return [];
  const at = curr.generatedAt;
  const decayed = new Set(satcat.filter((r) => r.DECAY_DATE).map((r) => String(r.NORAD_CAT_ID)));
  const events: LineEvent[] = [];
  const ev = (type: LineEvent["type"], id: string, from: Stage | null, to: Stage | null, name: string) =>
    events.push({ key, at, since: prev.generatedAt, type, noradId: Number(id), name, from, to });

  for (const [id, to] of Object.entries(curr.stages)) {
    const from = prev.stages[id];
    if (from === undefined) ev("arrived", id, null, to, curr.names[id]);
    else if (from !== to && TRANSITIONS[`${from}>${to}`]) ev(TRANSITIONS[`${from}>${to}`], id, from, to, curr.names[id]);
  }
  for (const [id, from] of Object.entries(prev.stages)) {
    if (curr.stages[id] !== undefined) continue;
    ev(decayed.has(id) ? "decayed" : "leftCatalog", id, from, null, prev.names[id] ?? id);
  }
  return events;
}

/**
 * Refuse a feed that lost a large share of the fleet since the last run: that is a
 * truncated or failed download, not 20% of a constellation re-entering in 6 hours.
 */
export function assertPlausibleFeed(key: LineKey, prev: LineState | null, currCount: number, maxDropShare = 0.2): void {
  if (!prev) return;
  const prevCount = Object.keys(prev.stages).length;
  if (prevCount >= 50 && currCount < prevCount * (1 - maxDropShare)) {
    throw new Error(`${key}: feed has ${currCount} satellites vs ${prevCount} last run; refusing a likely truncated download`);
  }
}
