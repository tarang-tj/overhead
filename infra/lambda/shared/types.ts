// Shapes shared by the ingest and API Lambdas.

/** The two constellations Overhead tracks as a supply chain (keys match tools/lib/celestrak.mjs). */
export const LINE_KEYS = ["leo", "starlink"] as const;
export type LineKey = (typeof LINE_KEYS)[number];
export const isLineKey = (k: string): k is LineKey => (LINE_KEYS as readonly string[]).includes(k);

export type Stage = "raising" | "onStation" | "descending" | "unknown";

/** Per-satellite stage at one ingest, kept in S3 so the next run can diff against it. */
export interface LineState {
  generatedAt: string;
  stages: Record<string, Stage>;
  names: Record<string, string>;
}

/** One point of the line's history (one DynamoDB item per constellation per run). */
export interface Snapshot {
  key: LineKey;
  at: string;
  inOrbit: number;
  raising: number;
  onStation: number;
  descending: number;
  unknown: number;
  launched: number;
  decayed: number;
  shells: number;
  arrivalRatePerDay90: number;
  impliedRaiseDays: number | null;
  gpFetchedAt: string;
}

export type EventType = "arrived" | "reachedStation" | "startedDescent" | "decayed" | "leftCatalog";

/** A change on the line between two runs: a work item moving between stages. */
export interface LineEvent {
  key: LineKey;
  at: string;
  /** generatedAt of the state this event was diffed against; part of the key so a retry overwrites. */
  since: string;
  type: EventType;
  noradId: number;
  name: string;
  from: Stage | null;
  to: Stage | null;
}

/** Storage port; the AWS adapter is lambda/shared/aws-store.ts, tests use an in-memory one. */
export interface LineStore {
  readState(key: LineKey): Promise<LineState | null>;
  writeState(key: LineKey, state: LineState): Promise<void>;
  archiveRaw(path: string, body: unknown): Promise<void>;
  putSnapshot(snapshot: Snapshot): Promise<void>;
  putEvents(events: LineEvent[]): Promise<void>;
}

/** Read port for the API. */
export interface LineReader {
  snapshotsSince(key: LineKey, sinceIso: string): Promise<Snapshot[]>;
  latestSnapshot(key: LineKey): Promise<Snapshot | null>;
  recentEvents(key: LineKey, limit: number): Promise<LineEvent[]>;
}
