// EventBridge-scheduled entry point. Wires the AWS store into runIngest and publishes
// metrics through CloudWatch Embedded Metric Format (a structured log line, no API call).
import { AwsLineStore } from "../shared/aws-store.ts";
import { runIngest, type IngestResult } from "./run-ingest.ts";

const store = new AwsLineStore(process.env.BUCKET_NAME!, process.env.TABLE_NAME!);

/** EMF record: SnapshotsWritten drives the staleness alarm; stage counts are for dashboards. */
export function emfRecord(r: IngestResult, now = Date.now()) {
  return {
    _aws: {
      Timestamp: now,
      CloudWatchMetrics: [
        { Namespace: "Overhead", Dimensions: [[]], Metrics: [{ Name: "SnapshotsWritten", Unit: "Count" }] },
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

export async function handler(): Promise<{ ok: true; results: Array<Omit<IngestResult, "snapshot">> }> {
  // /tmp is the only writable path in Lambda; the 2 h cache also stops a manual re-invoke
  // from downloading the same CelesTrak data twice (their usage policy).
  const results = await runIngest({ store, fetchOpts: { cacheDir: "/tmp/celestrak" } });
  for (const r of results) console.log(JSON.stringify(emfRecord(r)));
  return { ok: true, results: results.map(({ key, events, baseline }) => ({ key, events, baseline })) };
}
