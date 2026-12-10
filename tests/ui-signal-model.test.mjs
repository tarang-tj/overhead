import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { linkLoss, lossBounds, passSignal } from "../web/orbit/signal.js";
import { cardSignalModel, signalPanelModel } from "../web/ui/signal-model.js";

const table = JSON.parse(readFileSync(new URL("../web/data/signal-table.json", import.meta.url), "utf8"));
const bounds = lossBounds(table);

test("panel: no table says so, no satellite shows the empty state", () => {
  assert.equal(signalPanelModel(null, null).available, false);
  const m = signalPanelModel(null, bounds);
  assert.match(m.headline, /10 deg/);
  assert.equal(m.meter, 0);
});

test("panel: overhead link fills the meter, 10 deg is empty, parts are labelled", () => {
  const top = signalPanelModel({ name: "STARLINK-1", category: "starlink", ...linkLoss(table, 90, table.refHeightKm) }, bounds);
  assert.match(top.headline, /STARLINK-1 \(Starlink\)/);
  assert.ok(Math.abs(top.meter - 1) < 1e-9, `meter ${top.meter}`);
  assert.match(top.parts, /free space .* dB, air .* dB, buildings and trees .* dB/);
  const low = signalPanelModel({ name: "LEO-1", category: "leo", ...linkLoss(table, 10, 2000) }, bounds);
  assert.ok(low.meter < top.meter);
});

test("card chart: best point is drawn highest and the text names the gain", () => {
  const t0 = Date.UTC(2026, 11, 10, 3);
  const profile = [[t0, 12, 1900], [t0 + 60e3, 40, 800], [t0 + 120e3, 75, 570], [t0 + 180e3, 30, 1000], [t0 + 240e3, 11, 1950]];
  const m = cardSignalModel(passSignal(table, profile));
  assert.ok(m.best.y <= 4.0001, `best y ${m.best.y}`);
  assert.match(m.text, /75 deg up/);
  assert.match(m.path, /^M[\d.]+,[\d.]+( L[\d.]+,[\d.]+){4}$/);
  assert.equal(cardSignalModel(passSignal(table, profile.slice(0, 1))), null);
  assert.equal(cardSignalModel(null), null);
});
