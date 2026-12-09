import assert from "node:assert/strict";
import { test } from "node:test";
import { intParam, route } from "../lambda/api/routes.ts";
import type { Snapshot } from "../lambda/shared/types.ts";
import { MemoryStore } from "./memory-store.ts";

const NOW = new Date("2026-12-09T12:00:00Z");
const snap = (key: "leo" | "starlink", at: string): Snapshot => ({
  key, at, inOrbit: 10, raising: 2, onStation: 8, descending: 0, unknown: 0, launched: 10, decayed: 0,
  shells: 1, arrivalRatePerDay90: 0.5, impliedRaiseDays: 4, gpFetchedAt: at,
});

function seeded() {
  const s = new MemoryStore();
  s.snapshots.push(snap("leo", "2026-10-01T00:00:00.000Z"), snap("leo", "2026-12-09T06:00:00.000Z"), snap("starlink", "2026-12-09T06:00:00.000Z"));
  s.events.push(
    { key: "leo", at: "2026-12-09T06:00:00.000Z", since: "2026-12-09T00:00:00.000Z", type: "arrived", noradId: 1, name: "A", from: null, to: "raising" },
    { key: "leo", at: "2026-12-08T06:00:00.000Z", since: "2026-12-08T00:00:00.000Z", type: "reachedStation", noradId: 2, name: "B", from: "raising", to: "onStation" },
  );
  return s;
}

test("intParam: default, clamp, and rejection of junk", () => {
  assert.equal(intParam(undefined, 30, 365), 30);
  assert.equal(intParam("9999", 30, 365), 365);
  assert.equal(intParam("0", 30, 365), null);
  assert.equal(intParam("-3", 30, 365), null);
  assert.equal(intParam("1e3", 30, 365), null);
});

test("line history honours the days window", async () => {
  const r = await route("GET", "/v1/line/leo", { days: "30" }, seeded(), NOW);
  assert.equal(r.status, 200);
  assert.deepEqual((r.body as { points: Snapshot[] }).points.map((p) => p.at), ["2026-12-09T06:00:00.000Z"]);
  const all = await route("GET", "/v1/line/leo", { days: "90" }, seeded(), NOW);
  assert.equal((all.body as { points: Snapshot[] }).points.length, 2);
  const capped = await route("GET", "/v1/line/leo", { days: "365" }, seeded(), NOW);
  assert.equal((capped.body as { days: number }).days, 90);
});

test("events come newest first and respect limit", async () => {
  const r = await route("GET", "/v1/events/leo", { limit: "1" }, seeded(), NOW);
  assert.deepEqual((r.body as { events: { noradId: number }[] }).events.map((e) => e.noradId), [1]);
});

test("health is 200 when every line is fresh, 503 when one is missing or stale", async () => {
  const ok = await route("GET", "/v1/health", {}, seeded(), NOW);
  assert.equal(ok.status, 200);
  const empty = await route("GET", "/v1/health", {}, new MemoryStore(), NOW);
  assert.equal(empty.status, 503);
  const late = await route("GET", "/v1/health", {}, seeded(), new Date("2026-12-10T00:00:01Z"));
  assert.equal(late.status, 503);
  assert.equal(late.cacheSeconds, 0);
});

test("bad input gets 4xx, never a store call", async () => {
  assert.equal((await route("GET", "/v1/line/oneweb", {}, seeded(), NOW)).status, 404);
  assert.equal((await route("GET", "/v1/line/leo", { days: "abc" }, seeded(), NOW)).status, 400);
  assert.equal((await route("GET", "/v2/line/leo", {}, seeded(), NOW)).status, 404);
  assert.equal((await route("GET", "/v1/line/leo/extra", {}, seeded(), NOW)).status, 404);
  assert.equal((await route("POST", "/v1/line/leo", {}, seeded(), NOW)).status, 405);
});
