// End-to-end ingest on real CelesTrak responses (tests/fixtures, Amazon Leo, fetched 2026-11-08),
// served through the site's own fetcher. Only the network and storage are swapped out.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gpUrl, satcatUrl } from "../../tools/lib/celestrak.mjs";
import { buildConstellation } from "../../tools/lib/line.mjs";
import { runIngest } from "../lambda/ingest/run-ingest.ts";
import { MemoryStore } from "./memory-store.ts";

const FIX = new URL("../../tests/fixtures/", import.meta.url);
const leoGp = JSON.parse(await readFile(new URL("leo-gp.json", FIX), "utf8"));
const leoSatcat = JSON.parse(await readFile(new URL("leo-satcat.json", FIX), "utf8"));
const NOW = new Date("2026-11-08T06:00:00Z");

/** fetch stand-in: real fixture rows by URL; Starlink reuses the Leo rows (same shape). */
function feed(gp: unknown[], satcat: unknown[], status = 200) {
  const calls: string[] = [];
  const fetchImpl = async (url: string) => {
    calls.push(url);
    const body = url.includes("gp.php") ? gp : satcat;
    return { status, text: async () => JSON.stringify(body) };
  };
  return { calls, fetchImpl };
}

async function run(store: MemoryStore, f: ReturnType<typeof feed>, now = NOW) {
  const cacheDir = await mkdtemp(join(tmpdir(), "overhead-ingest-")); // fresh cache: no cross-run hits
  try {
    return await runIngest({ store, now, fetchOpts: { fetchImpl: f.fetchImpl, cacheDir, now: now.getTime() } });
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
}

test("baseline run records the same line the site computes, archives raw, emits no events", async () => {
  const store = new MemoryStore();
  const f = feed(leoGp, leoSatcat);
  const { results, errors } = await run(store, f);
  assert.deepEqual(errors, []);

  assert.deepEqual(f.calls, [gpUrl("kuiper"), satcatUrl("KUIPER"), gpUrl("starlink"), satcatUrl("STARLINK")]);
  assert.deepEqual(results.map((r) => [r.key, r.events, r.baseline]), [["leo", 0, true], ["starlink", 0, true]]);

  const site = buildConstellation({ key: "leo", label: "Amazon Leo", catalogName: "KUIPER", gp: leoGp, satcat: leoSatcat, now: NOW });
  const snap = store.snapshots.find((s) => s.key === "leo")!;
  assert.equal(snap.inOrbit, leoGp.length);
  assert.equal(snap.raising, site.stages.raising);
  assert.equal(snap.onStation, site.stages.onStation);
  assert.equal(snap.at, NOW.toISOString());

  // Per-satellite state agrees with the site's aggregate counts, stage by stage.
  const stages = Object.values(store.states.get("leo")!.stages);
  for (const s of ["raising", "onStation", "descending", "unknown"] as const) {
    assert.equal(stages.filter((x) => x === s).length, site.stages[s], `stage ${s}`);
  }
  assert.ok(store.raw.has("raw/2026-11-08/0600/kuiper-gp.json.gz"));
  assert.ok(store.raw.has("raw/2026-11-08/0600/starlink-satcat.json.gz"));
});

test("second run emits arrivals and catalog drops against the stored state", async () => {
  const store = new MemoryStore();
  await run(store, feed(leoGp, leoSatcat));
  const dropped = leoGp.slice(0, 3);
  const arrival = { ...leoGp[3], NORAD_CAT_ID: 99001, OBJECT_NAME: "KUIPER-NEW" };
  const later = new Date(NOW.getTime() + 6 * 3600e3);
  const { results } = await run(store, feed([...leoGp.slice(3), arrival], leoSatcat), later);

  const leo = store.events.filter((e) => e.key === "leo");
  assert.equal(results[0].events, 4);
  assert.deepEqual(leo.filter((e) => e.type === "arrived").map((e) => e.name), ["KUIPER-NEW"]);
  assert.deepEqual(
    leo.filter((e) => e.type === "decayed" || e.type === "leftCatalog").map((e) => e.noradId).sort(),
    dropped.map((g: { NORAD_CAT_ID: number }) => g.NORAD_CAT_ID).sort(),
  );
  assert.equal(store.snapshots.length, 4);
});

test("a truncated feed is refused and leaves the stored state untouched; force accepts it once", async () => {
  const store = new MemoryStore();
  await run(store, feed(leoGp, leoSatcat));
  const before = structuredClone(store.states.get("leo"));
  const { results, errors } = await run(store, feed(leoGp.slice(0, 40), leoSatcat));
  assert.deepEqual(results, []);
  assert.deepEqual(errors.map((e) => e.key), ["leo", "starlink"]);
  assert.match(errors[0].message, /truncated download/);
  assert.deepEqual(store.states.get("leo"), before);
  assert.equal(store.snapshots.length, 2);

  const cacheDir = await mkdtemp(join(tmpdir(), "overhead-ingest-"));
  const f = feed(leoGp.slice(0, 40), leoSatcat);
  const forced = await runIngest({ store, now: NOW, force: ["leo"], fetchOpts: { fetchImpl: f.fetchImpl, cacheDir, now: NOW.getTime() } });
  await rm(cacheDir, { recursive: true, force: true });
  assert.deepEqual(forced.results.map((r) => r.key), ["leo"]);
  assert.deepEqual(forced.errors.map((e) => e.key), ["starlink"]);
  assert.equal(Object.keys(store.states.get("leo")!.stages).length, 40);
});

test("a CelesTrak non-200 for one constellation does not block the other", async () => {
  const store = new MemoryStore();
  const ok = feed(leoGp, leoSatcat);
  const fetchImpl = async (url: string) =>
    url.includes("kuiper") || url.includes("KUIPER") ? { status: 429, text: async () => "" } : ok.fetchImpl(url);
  const cacheDir = await mkdtemp(join(tmpdir(), "overhead-ingest-"));
  const { results, errors } = await runIngest({ store, now: NOW, fetchOpts: { fetchImpl, cacheDir, now: NOW.getTime() } });
  await rm(cacheDir, { recursive: true, force: true });
  assert.deepEqual(errors.map((e) => e.key), ["leo"]);
  assert.match(errors[0].message, /CelesTrak 429/);
  assert.deepEqual(results.map((r) => r.key), ["starlink"]);
  assert.equal(store.states.has("leo"), false);
  assert.ok([...store.raw.keys()].every((k) => k.includes("starlink")));
});

test("a retry after a partial failure re-emits events under the same keys (no duplicates in DynamoDB)", async () => {
  class FlakyStore extends MemoryStore {
    failWrites = 0;
    async writeState(key: Parameters<MemoryStore["writeState"]>[0], state: Parameters<MemoryStore["writeState"]>[1]) {
      if (this.failWrites-- > 0) throw new Error("S3 put failed");
      return super.writeState(key, state);
    }
  }
  const store = new FlakyStore();
  await run(store, feed(leoGp, leoSatcat));
  const next = feed([...leoGp.slice(2), { ...leoGp[2], NORAD_CAT_ID: 99002 }], leoSatcat);
  const t1 = new Date(NOW.getTime() + 6 * 3600e3);
  store.failWrites = 2; // events and snapshots land, state does not: both constellations fail late
  const first = await run(store, next, t1);
  assert.equal(first.errors.length, 2);
  const keysOf = (evs: typeof store.events) => evs.map((e) => `${e.key}|${e.since}#${e.noradId}#${e.type}`).sort();
  const attempt1 = keysOf(store.events);
  store.events = [];
  await run(store, feed([...leoGp.slice(2), { ...leoGp[2], NORAD_CAT_ID: 99002 }], leoSatcat), new Date(t1.getTime() + 600e3));
  assert.ok(attempt1.length > 0);
  assert.deepEqual(keysOf(store.events), attempt1);
});
