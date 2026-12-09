// EventBridge-scheduled entry point. Wires the AWS store into runIngest and publishes
// metrics through CloudWatch Embedded Metric Format (a structured log line, no API call).
import { AwsLineStore } from "../shared/aws-store.ts";
import { LINE_KEYS, type LineKey } from "../shared/types.ts";
import { runIngest, type IngestResult } from "./run-ingest.ts";

const store = new AwsLineStore(process.env.BUCKET_NAME!, process.env.TABLE_NAME!);

/** EMF record: SnapshotsWritten drives the staleness alarm; stage counts are for dashboards. */
export function emfRecord(r: IngestResult, now = Date.now()) {
  return {
    _aws: {
      Timestamp: now,
      CloudWatchMetrics: [
        { Namespace: "Overhead", Dimensions: [[], ["Constellation"]], Metrics: [{ Name: "SnapshotsWritten", Unit: "Count" }] },
        {
          Namespace: "Overhead",
          Dimensions: [["Constellation"]],
          Metrics: ["InOrbit", "Raising", "OnStation", "Descending", "LineEvents"].map((Name) => ({ Name, Unit: "Count" })),
        },
      ],
    },
    Constellation: r.key,
    SnapshotsWritten: 1,
    InOrbit: r.snapshot.inOrbit,
    Raising: r.snapshot.raising,
    OnStation: r.snapshot.onStation,
    Descending: r.snapshot.descending,
    LineEvents: r.events,
  };
}

/** Manual invoke payload: { "force": ["leo"] } accepts a verified large fleet drop once. */
export function parseForce(event: unknown): LineKey[] {
  const f = (event as { force?: unknown } | null)?.force;
  if (!Array.isArray(f)) return [];
  return f.filter((k): k is LineKey => (LINE_KEYS as readonly unknown[]).includes(k));
}

export async function handler(event?: unknown): Promise<{ ok: true; results: Array<Omit<IngestResult, "snapshot">> }> {
  // /tmp is the only writable path in Lambda; the 2 h cache also stops a manual re-invoke
  // from downloading the same CelesTrak data twice (their usage policy).
  const { results, errors } = await runIngest({ store, fetchOpts: { cacheDir: "/tmp/celestrak" }, force: parseForce(event) });
  for (const r of results) console.log(JSON.stringify(emfRecord(r)));
  if (errors.length) throw new Error(`ingest failed for ${errors.map((e) => `${e.key}: ${e.message}`).join("; ")}`);
  return { ok: true, results: results.map(({ key, events, baseline }) => ({ key, events, baseline })) };
}
