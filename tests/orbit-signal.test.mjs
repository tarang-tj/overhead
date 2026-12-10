import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  slantRangeKm, fsplDb, rowAt, linkLoss, lossBounds, quality, signalSweep, passSignal, MIN_EL_DEG,
} from "../web/orbit/signal.js";

const table = JSON.parse(readFileSync(new URL("../web/data/signal-table.json", import.meta.url)));

test("table: provenance, Ka 20 GHz, one row per degree 10..90", () => {
  assert.match(table.model, /TR 38\.811/);
  assert.equal(table.freqHz, 20e9);
  assert.equal(table.rows.length, 81);
  table.rows.forEach((r, i) => assert.equal(r.el, MIN_EL_DEG + i));
  assert.ok(table.versions.openntn && table.versions.sionna);
});

test("independent check: site FSPL matches OpenNTN's FSPL at every row within 0.01 dB", () => {
  for (const r of table.rows) {
    const mine = fsplDb(slantRangeKm(table.refHeightKm, r.el), table.freqHz);
    assert.ok(Math.abs(mine - r.refFsplDb) < 0.01, `el ${r.el}: ${mine} vs ${r.refFsplDb}`);
  }
});

test("fspl closed form: 550 km straight up at 20 GHz is 173.28 dB", () => {
  assert.equal(slantRangeKm(550, 90).toFixed(6), "550.000000");
  assert.ok(Math.abs(fsplDb(550, 20e9) - 173.278) < 0.01);
});

test("rowAt: 10 deg anchors exact, interpolated between, null below 10 deg", () => {
  assert.equal(rowAt(table, 9.9), null);
  assert.equal(rowAt(null, 45), null);
  for (const el of [10, 20, 50, 90]) {
    const r = rowAt(table, el), row = table.rows[el - MIN_EL_DEG];
    for (const k of ["gasDb", "scintDb", "clutterDb", "pLos"]) assert.ok(Math.abs(r[k] - row[k]) < 1e-9, `${k} at ${el}`);
  }
  const mid = rowAt(table, 15);
  assert.ok(Math.abs(mid.clutterDb - (table.rows[0].clutterDb + table.rows[10].clutterDb) / 2) < 1e-9);
});

test("no step across the old 10 deg band edges: loss is continuous", () => {
  for (const edge of [14.5, 24.5, 44.5, 84.5]) {
    const a = linkLoss(table, edge - 0.1, slantRangeKm(550, edge - 0.1)).totalDb;
    const b = linkLoss(table, edge + 0.1, slantRangeKm(550, edge + 0.1)).totalDb;
    assert.ok(Math.abs(a - b) < 0.5, `edge ${edge}: ${a} vs ${b}`);
  }
});

test("lossBounds: malformed table degrades to null instead of throwing", () => {
  assert.equal(lossBounds({ rows: [] }), null);
  assert.equal(lossBounds({ ...table, refHeightKm: undefined }), null);
});

test("average loss falls monotonically as the satellite climbs (fixed height)", () => {
  let prev = Infinity;
  for (let el = 10; el <= 90; el++) {
    const t = linkLoss(table, el, slantRangeKm(550, el)).totalDb;
    assert.ok(t <= prev + 1e-9, `el ${el}: ${t} > ${prev}`);
    prev = t;
  }
});

test("linkLoss: parts add up; clutter weighted by the blocked chance", () => {
  const l = linkLoss(table, 30, 1000);
  const r = rowAt(table, 30);
  assert.ok(Math.abs(l.avgClutterDb - (1 - r.pLos) * r.clutterDb) < 1e-9);
  assert.ok(Math.abs(l.totalDb - (l.fsplDb + l.gasDb + l.scintDb + l.avgClutterDb)) < 1e-9);
  assert.equal(linkLoss(table, 5, 1000), null);
  assert.equal(linkLoss(table, 30, NaN), null);
});

test("quality: 1 overhead, 0 at 10 deg, clamped", () => {
  const b = lossBounds(table);
  assert.ok(b.worst - b.best > 15 && b.worst - b.best < 25, JSON.stringify(b));
  assert.equal(quality(b.best, b), 1);
  assert.equal(quality(b.worst, b), 0);
  assert.equal(quality(b.best - 5, b), 1);
  assert.equal(quality(b.worst + 5, b), 0);
});

test("signalSweep: picks the highest satellite, skips excluded and low ones", () => {
  const obs = { x: 6371, y: 0, z: 0 }, up = { x: 1, y: 0, z: 0 };
  // 0: straight up 550 km; 1: low (about 5 deg); 2: 45 deg-ish; 3: excluded but overhead
  const pos = new Float32Array([6921, 0, 0, 6400, 2000, 0, 6871, 500, 0, 6900, 0, 0]);
  const out = new Float32Array(4);
  const best = signalSweep(pos, 4, obs, up, (i) => i !== 3, table, lossBounds(table), out);
  assert.equal(best, 0);
  assert.equal(out[1], -1);
  assert.equal(out[3], -1);
  assert.ok(out[0] > out[2] && out[2] > 0);
});

test("passSignal: best minute is the lowest loss, worst the highest", () => {
  const prof = [[0, 12, slantRangeKm(550, 12)], [60e3, 70, slantRangeKm(550, 70)], [120e3, 20, slantRangeKm(550, 20)], [180e3, 8, 2500]];
  const s = passSignal(table, prof);
  assert.equal(s.points.length, 3);
  assert.equal(s.best.t, 60e3);
  assert.equal(s.worst.t, 0);
  assert.equal(passSignal(table, []), null);
  assert.equal(passSignal(null, prof), null);
});
