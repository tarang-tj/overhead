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
  const results = await run(store, f);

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
  assert.ok(store.raw.has("raw/2026-11-08/0600/kuiper-gp.json"));
  assert.ok(store.raw.has("raw/2026-11-08/0600/starlink-satcat.json"));
});

test("second run emits arrivals and catalog drops against the stored state", async () => {
  const store = new MemoryStore();
  await run(store, feed(leoGp, leoSatcat));
  const dropped = leoGp.slice(0, 3);
  const arrival = { ...leoGp[3], NORAD_CAT_ID: 99001, OBJECT_NAME: "KUIPER-NEW" };
  const later = new Date(NOW.getTime() + 6 * 3600e3);
  const results = await run(store, feed([...leoGp.slice(3), arrival], leoSatcat), later);

  const leo = store.events.filter((e) => e.key === "leo");
  assert.equal(results[0].events, 4);
  assert.deepEqual(leo.filter((e) => e.type === "arrived").map((e) => e.name), ["KUIPER-NEW"]);
  assert.deepEqual(
    leo.filter((e) => e.type === "decayed" || e.type === "leftCatalog").map((e) => e.noradId).sort(),
    dropped.map((g: { NORAD_CAT_ID: number }) => g.NORAD_CAT_ID).sort(),
  );
  assert.equal(store.snapshots.length, 4);
});

test("a truncated feed throws and leaves the stored state untouched", async () => {
  const store = new MemoryStore();
  await run(store, feed(leoGp, leoSatcat));
  const before = structuredClone(store.states.get("leo"));
  await assert.rejects(run(store, feed(leoGp.slice(0, 40), leoSatcat)), /truncated download/);
  assert.deepEqual(store.states.get("leo"), before);
  assert.equal(store.snapshots.length, 2);
});

test("a CelesTrak non-200 stops the run before anything is written", async () => {
  const store = new MemoryStore();
  await assert.rejects(run(store, feed(leoGp, leoSatcat, 429)), /CelesTrak 429/);
  assert.equal(store.snapshots.length + store.raw.size + store.states.size, 0);
});
