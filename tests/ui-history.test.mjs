import test from "node:test";
import assert from "node:assert/strict";
import { historyModel, sparkPath } from "../web/ui/history-model.js";
import { fetchHistory } from "../web/live/history-source.js";

const pt = (at, inOrbit, raising) => ({ key: "leo", at, inOrbit, raising, onStation: inOrbit - raising });

test("sparkPath needs two finite values and spans the box", () => {
  assert.equal(sparkPath([5]), null);
  assert.equal(sparkPath([NaN, 3]), null);
  const p = sparkPath([1, 3, 2], 240, 40).split(" ");
  assert.equal(p.length, 3);
  assert.equal(p[0], "0.0,38.0"); // min at the bottom edge (2 px inset)
  assert.equal(p[1], "120.0,2.0"); // max at the top edge
  assert.equal(p[2].split(",")[0], "240.0");
  assert.ok(sparkPath([4, 4]), "a flat series still draws");
});

test("history model: ordering, single-snapshot state, event text", () => {
  const m = historyModel({
    leo: {
      points: [pt("2026-12-09T15:14:00Z", 430, 5), pt("2026-12-09T09:14:00Z", 427, 3)],
      events: [{ at: "2026-12-09T15:14:00Z", type: "reachedStation", name: "KUIPER-00500" }],
    },
    starlink: { points: [pt("2026-12-09T09:14:00Z", 11163, 20)], events: [] },
  });
  const [leo, starlink] = m;
  assert.equal(leo.label, "Amazon Leo");
  assert.equal(leo.count, 2);
  assert.match(leo.latest, /430 in orbit, 5 raising/); // newest point wins even when unsorted
  assert.ok(leo.raising && leo.inOrbit && leo.range);
  assert.match(leo.events[0], /KUIPER-00500 reached its operating shell$/);
  assert.equal(starlink.count, 1);
  assert.equal(starlink.raising, null);
  assert.match(starlink.latest, /11,163 in orbit/);
  assert.equal(historyModel(null), null);
});

test("fetchHistory returns both lines, and null (never throws) on any failure", async () => {
  const urls = [];
  const ok = async (url) => {
    urls.push(url);
    return { ok: true, json: async () => (url.includes("/line/") ? { points: [pt("2026-12-09T09:14:00Z", 1, 1)] } : { events: [] }) };
  };
  const data = await fetchHistory({ fetchImpl: ok, base: "https://api.test" });
  assert.deepEqual(Object.keys(data).sort(), ["leo", "starlink"]);
  assert.ok(urls.includes("https://api.test/v1/line/leo?days=90"));
  assert.ok(urls.includes("https://api.test/v1/events/starlink?limit=8"));

  const warn = console.warn; console.warn = () => {};
  try {
    assert.equal(await fetchHistory({ fetchImpl: async () => ({ ok: false, status: 503 }) }), null);
    assert.equal(await fetchHistory({ fetchImpl: async () => { throw new TypeError("offline"); } }), null);
  } finally { console.warn = warn; }
});
