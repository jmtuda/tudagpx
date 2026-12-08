import test from "node:test";
import assert from "node:assert/strict";
import { elevationGain, ELEVATION_METHOD } from "../src/utils/elevationGain.js";
import { stats, distance } from "../src/utils/workspace.js";
import { libraryMetrics, libraryMetricsHelp } from "../src/utils/libraryMetrics.js";
import { compactLibraryItem, normalizeConfirmedLibrary } from "../src/utils/compactLibrary.js";
import { createWorkspacePatch, emptyCloudWorkspace } from "../src/utils/workspacePatch.js";

const track = (values) => values.map((ele, i) => ({ lat: 40 + i / 100000, lon: -4, ele }));
const gain = (...runs) => elevationGain(runs.map(track));
const rawGain = (tracks) => {
  let ascent = 0, descent = 0;
  for (const points of tracks) for (let i = 1; i < points.length; i++) {
    if (!Number.isFinite(points[i].ele) || !Number.isFinite(points[i - 1].ele)) continue;
    ascent += Math.max(0, points[i].ele - points[i - 1].ele);
    descent += Math.max(0, points[i - 1].ele - points[i].ele);
  }
  return { ascent, descent };
};

test("flat synthetic noise is not counted as climbing", () => {
  const points = track(Array.from({ length: 1001 }, (_, i) => 100 + i % 2));
  assert.deepEqual(rawGain([points]), { ascent: 500, descent: 500 });
  assert.deepEqual(elevationGain([points]), { ascent: 0, descent: 0 });
});
test("gentle climbs accumulate in full, rather than discarding each small step", () => {
  assert.deepEqual(gain(Array.from({ length: 1001 }, (_, i) => 100 + i / 10)), { ascent: 100, descent: 0 });
  assert.deepEqual(gain([100, 200]), { ascent: 100, descent: 0 });
  assert.deepEqual(gain([100, 110, 109, 110, 120]), { ascent: 20, descent: 0 });
  assert.deepEqual(gain([120, 110, 111, 110, 100]), { ascent: 0, descent: 20 });
});
test("real reversals and final confirmed climbs retain the complete rise", () => {
  assert.deepEqual(gain([100, 110, 107, 120, 100]), { ascent: 23, descent: 23 });
  assert.deepEqual(gain([100, 110, 108]), { ascent: 10, descent: 0 });
  assert.deepEqual(gain([100, 103, 100]), { ascent: 3, descent: 3 });
  assert.deepEqual(gain([100, 102.99, 100]), { ascent: 0, descent: 0 });
  assert.deepEqual(gain([100, 110.49], [100, 110.49]), { ascent: 20.97999999999999, descent: 0 });
  assert.equal(stats([track([100, 110.49]), track([100, 110.49])]).ascent, 21);
});
test("missing elevations and disconnected tracks never create vertical bridges", () => {
  assert.deepEqual(gain([100, 102, null, 1000, 1002], [2000, 2002]), { ascent: 0, descent: 0 });
  assert.deepEqual(gain([100, 110, null, 200, 210], [500, 510]), { ascent: 30, descent: 0 });
  assert.deepEqual(gain([100, undefined, 900], [null, null], []), { ascent: 0, descent: 0 });
  assert.deepEqual(gain([100, NaN, 900, Infinity, 1000]), { ascent: 0, descent: 0 });
  assert.deepEqual(elevationGain([]), { ascent: 0, descent: 0 });
});
test("filter is read-only and leaves distance, elevations and missing counts intact", () => {
  const points = track([100, 101, 100, null, 110, 111, 110]);
  const before = structuredClone(points);
  for (const point of points) Object.freeze(point);
  Object.freeze(points);
  const metrics = stats([points]);
  assert.deepEqual(points, before);
  assert.equal(metrics.missing, 1);
  assert.equal(metrics.ascent, 0);
  assert.equal(metrics.km, points.slice(1).reduce((sum, p, i) => sum + distance(points[i], p), 0) / 1000);
});
test("deterministic walks: ascent never exceeds raw sums, reversals exchange ascent/descent", () => {
  let state = 714983;
  for (let run = 0; run < 500; run++) {
    let height = 100;
    const points = Array.from({ length: 101 }, (_, i) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      height += (state % 101 - 50) / 10;
      return { lat: 40 + i / 10000, lon: -4, ele: i % 29 === 0 ? null : height };
    });
    const filtered = elevationGain([points]), raw = rawGain([points]);
    const reverse = elevationGain([[...points].reverse()]);
    assert.ok(filtered.ascent <= raw.ascent + 1e-8);
    assert.ok(filtered.descent <= raw.descent + 1e-8);
    assert.ok(Math.abs(reverse.ascent - filtered.descent) < 1e-8);
    assert.ok(Math.abs(reverse.descent - filtered.ascent) < 1e-8);
  }
});
test("invalid thresholds are rejected, and an explicit alternate threshold works", () => {
  for (const threshold of [0, -1, NaN, Infinity, null]) assert.throws(() => elevationGain([], threshold), /umbral/);
  assert.deepEqual(elevationGain([track([100, 104, 100, 104, 100])], 5), { ascent: 0, descent: 0 });
});
test("full legacy geometry recalculates; a current catalog summary is trusted without assets", () => {
  const points = track([100, 101, 100, 101, 100]);
  const summary = { km: 42, ascent: 999, descent: 999, missing: 0 };
  const item = { id: "legacy", tracks: [points], originalBase64: "ZXhhY3Rv", summary };
  assert.equal(libraryMetrics(item).ascent, 0);
  assert.equal(libraryMetrics({ ...item, contentStored: true, geometryLoaded: true }).ascent, 0);
  const compact = compactLibraryItem(item, { confirmed: true });
  assert.equal(compact.summary.ascent, 0);
  assert.equal(compact.summary.elevationMethod, ELEVATION_METHOD);
  assert.equal(compact.tracks, undefined);
  assert.equal(compact.originalBase64, undefined);
  const current = { ...summary, ascent: 700, elevationMethod: ELEVATION_METHOD };
  assert.equal(libraryMetrics({ contentStored: true, summary: current }), current);
  assert.match(libraryMetricsHelp(current), /umbral de 3 m/);
  assert.equal(libraryMetrics({ contentStored: true, summary }), summary);
  assert.match(libraryMetricsHelp(summary), /cálculo anterior/);
});
test("legacy confirmed summaries cannot become accidental metadata write payloads", () => {
  const points = track([100, 101, 100, 101, 100]);
  const old = { id: "r", name: "r", contentRevision: 0, contentStored: true, summary: { km: 1, ascent: 2, descent: 2, missing: 0 }, bounds: { north: 41, south: 40, west: -4, east: -3 } };
  const confirmed = { ...emptyCloudWorkspace(), routes: [old] };
  const materialized = { ...confirmed, routes: [{ ...old, name: "renamed", geometryLoaded: true, tracks: [points], originalBase64: "ZXhhY3Rv" }] };
  const normalized = normalizeConfirmedLibrary(materialized, confirmed);
  assert.deepEqual(normalized.routes[0].summary, old.summary);
  assert.deepEqual(createWorkspacePatch(confirmed, normalized), { routes: [{ id: "r", fields: { name: "renamed" } }] });
  assert.deepEqual(materialized.routes[0].tracks, [points]);
  assert.equal(materialized.routes[0].originalBase64, "ZXhhY3Rv");
});
