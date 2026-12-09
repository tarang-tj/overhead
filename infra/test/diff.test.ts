import assert from "node:assert/strict";
import { test } from "node:test";
import { assertPlausibleFeed, diffLine } from "../lambda/ingest/diff.ts";
import type { LineState, Stage } from "../lambda/shared/types.ts";

const state = (at: string, stages: Record<string, Stage>): LineState => ({
  generatedAt: at, stages, names: Object.fromEntries(Object.keys(stages).map((id) => [id, `SAT-${id}`])),
});

test("first run is a baseline with no events", () => {
  assert.deepEqual(diffLine("leo", null, state("t1", { 1: "raising", 2: "onStation" }), []), []);
});

test("arrivals, stage moves, decays and catalog drops become events", () => {
  const prev = state("t1", { 1: "raising", 2: "onStation", 3: "onStation", 4: "onStation", 5: "unknown" });
  const curr = state("t2", { 1: "onStation", 2: "descending", 5: "onStation", 9: "raising" });
  const satcat = [{ NORAD_CAT_ID: 3, DECAY_DATE: "2026-12-01" }, { NORAD_CAT_ID: 4, DECAY_DATE: null }];
  const ev = diffLine("leo", prev, curr, satcat);
  const by = Object.fromEntries(ev.map((e) => [e.noradId, e]));
  assert.equal(ev.length, 5); // 5 (unknown -> onStation) is noise, not an event
  assert.deepEqual([by[1].type, by[1].from, by[1].to], ["reachedStation", "raising", "onStation"]);
  assert.equal(by[2].type, "startedDescent");
  assert.equal(by[3].type, "decayed");
  assert.equal(by[4].type, "leftCatalog");
  assert.deepEqual([by[9].type, by[9].from, by[9].to, by[9].name], ["arrived", null, "raising", "SAT-9"]);
  assert.ok(ev.every((e) => e.at === "t2" && e.since === "t1" && e.key === "leo"));
});

test("a feed that lost over 20% of the fleet is refused; small drops and baselines pass", () => {
  const prev = state("t1", Object.fromEntries(Array.from({ length: 100 }, (_, i) => [i, "onStation" as Stage])));
  assert.throws(() => assertPlausibleFeed("starlink", prev, 79), /refusing a likely truncated download/);
  assert.doesNotThrow(() => assertPlausibleFeed("starlink", prev, 80));
  assert.doesNotThrow(() => assertPlausibleFeed("starlink", null, 0));
  // Tiny fleets are exempt: losing 2 of 10 is plausible.
  assert.doesNotThrow(() => assertPlausibleFeed("leo", state("t1", { 1: "raising", 2: "raising" }), 0));
});
