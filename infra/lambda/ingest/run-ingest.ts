// One ingest run: fetch each constellation from CelesTrak, build the same line block the
// site builds, diff against the last run, then archive + record. Storage is a port so the
// whole run is testable on cached CelesTrak responses without an AWS account.
import { CONSTELLATIONS, fetchConstellation } from "../../../tools/lib/celestrak.mjs";
import { buildConstellation } from "../../../tools/lib/line.mjs";
import { LINE_KEYS, type LineKey, type LineStore, type Snapshot } from "../shared/types.ts";
import { assertPlausibleFeed, diffLine, stagesFor, type GpRow, type SatcatRow } from "./diff.ts";

export interface IngestOptions {
  store: LineStore;
  /** Passed to fetchCelestrak (cacheDir, fetchImpl, now); the Lambda uses /tmp as the cache. */
  fetchOpts?: Record<string, unknown>;
  now?: Date;
  /** Constellations whose plausibility check is skipped for this run (a real, verified fleet drop). */
  force?: readonly LineKey[];
}

export interface IngestResult { key: LineKey; snapshot: Snapshot; events: number; baseline: boolean }
export interface IngestRun { results: IngestResult[]; errors: Array<{ key: LineKey; message: string }> }

/** S3 key prefix for this run's raw CelesTrak responses, e.g. raw/2026-12-09/0600. */
export const rawPrefix = (iso: string) => `raw/${iso.slice(0, 10)}/${iso.slice(11, 16).replace(":", "")}`;

/**
 * Each constellation is independent: one failing (a renamed CelesTrak group, a truncated feed)
 * must not stop the other. Errors are collected and returned; the handler rethrows them after
 * recording what succeeded, so the Errors alarm still fires.
 */
export async function runIngest({ store, fetchOpts, now = new Date(), force = [] }: IngestOptions): Promise<IngestRun> {
  const run: IngestRun = { results: [], errors: [] };
  for (const key of LINE_KEYS) {
    try {
      run.results.push(await ingestOne(key, store, now, fetchOpts, force.includes(key)));
    } catch (e) {
      run.errors.push({ key, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return run;
}

async function ingestOne(
  key: LineKey, store: LineStore, now: Date, fetchOpts: IngestOptions["fetchOpts"], force: boolean,
): Promise<IngestResult> {
  const at = now.toISOString();
  {
    const c = CONSTELLATIONS[key];
    const { gp, satcat } = await fetchConstellation(c, fetchOpts);
    const gpRows = gp.data as GpRow[];
    const satcatRows = satcat.data as SatcatRow[];

    const prev = await store.readState(key);
    if (!force) assertPlausibleFeed(key, prev, gpRows.length);

    const block = buildConstellation({
      key, label: c.label, catalogName: c.catalogName, gp: gpRows, satcat: satcatRows, now,
    });
    const curr = stagesFor(gpRows, satcatRows, block.shells, now, at);
    const events = diffLine(key, prev, curr, satcatRows);

    const prefix = rawPrefix(at);
    await store.archiveRaw(`${prefix}/${c.group}-gp.json.gz`, gpRows);
    await store.archiveRaw(`${prefix}/${c.group}-satcat.json.gz`, satcatRows);

    const snapshot: Snapshot = {
      key,
      at,
      inOrbit: block.inOrbit,
      raising: block.stages.raising,
      onStation: block.stages.onStation,
      descending: block.stages.descending,
      unknown: block.stages.unknown,
      launched: block.stages.launched,
      decayed: block.stages.decayed,
      shells: block.shells.length,
      arrivalRatePerDay90: block.arrivalRatePerDay90,
      impliedRaiseDays: block.impliedRaiseDays,
      gpFetchedAt: gp.fetchedAt,
    };
    await store.putEvents(events);
    await store.putSnapshot(snapshot);
    // State goes last: if anything above throws, the next run diffs against the same baseline.
    await store.writeState(key, curr);
    return { key, snapshot, events: events.length, baseline: prev === null };
  }
}
