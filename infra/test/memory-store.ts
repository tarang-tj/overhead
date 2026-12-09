// In-memory implementation of the storage ports, for tests. Same contract as AwsLineStore.
import type { LineEvent, LineKey, LineReader, LineState, LineStore, Snapshot } from "../lambda/shared/types.ts";

export class MemoryStore implements LineStore, LineReader {
  states = new Map<LineKey, LineState>();
  raw = new Map<string, unknown>();
  snapshots: Snapshot[] = [];
  events: LineEvent[] = [];

  async readState(key: LineKey) { return this.states.get(key) ?? null; }
  async writeState(key: LineKey, state: LineState) { this.states.set(key, structuredClone(state)); }
  async archiveRaw(path: string, body: unknown) { this.raw.set(path, body); }
  async putSnapshot(s: Snapshot) { this.snapshots.push(s); }
  async putEvents(e: LineEvent[]) { this.events.push(...e); }

  async snapshotsSince(key: LineKey, since: string) {
    return this.snapshots.filter((s) => s.key === key && s.at >= since).sort((a, b) => a.at.localeCompare(b.at));
  }
  async latestSnapshot(key: LineKey) {
    return this.snapshots.filter((s) => s.key === key).sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
  }
  async recentEvents(key: LineKey, limit: number) {
    return this.events.filter((e) => e.key === key).sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
  }
}
