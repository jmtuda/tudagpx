import test from "node:test";
import assert from "node:assert/strict";
import { buildLibraryBackup } from "../src/utils/libraryBackup.js";
import { libraryMetrics } from "../src/utils/libraryMetrics.js";
import { ELEVATION_METHOD } from "../src/utils/elevationGain.js";

const points = [{ lat: 40, lon: -4, ele: 100 }, { lat: 40.1, lon: -4.1, ele: 110 }];
test("summaries use complete geometry metrics rather than preview length", () => {
  const summary = { km: 42, ascent: 1100, descent: 900, missing: 0, elevationMethod: ELEVATION_METHOD };
  assert.equal(libraryMetrics({ tracks: [points], summary }), summary);
  assert.equal(libraryMetrics({ tracks: [points] }).ascent, 10);
});
test("complete backups resolve records sequentially, omit derived duplicates, retain all actual work", async () => {
  const draft = [{ id: "open", name: "Pendiente", points, overwriteTarget: { collection: "routes", id: "r", revision: 3 } }];
  const data = { schema: 1, routes: [{ id: "r", name: "Ruta", contentStored: true, tracks: [[points[0]]], contentRevision: 3, completed: true }], segments: [{ id: "s", name: "Segmento", points: [points[0]], contentStored: true }], draft, draftName: "Trabajo ñ 🚲", projects: [] };
  const progress = [], calls = [];
  const blob = await buildLibraryBackup(data, async (item, options) => {
    calls.push([item.id, options]);
    return { ...item, tracks: [points], points: item.kind === "segment" ? points : undefined, originalBase64: "77u/ZXhhY3Rv", original: "duplicate XML", geometryLoaded: true, summary: { km: 1 }, bounds: { north: 40 } };
  }, (...values) => progress.push(values));
  const copy = JSON.parse(await blob.text());
  assert.deepEqual(calls, [["r", { full: true }], ["s", { full: true }]]);
  assert.deepEqual(progress, [[1, 2], [2, 2]]);
  assert.equal(copy.routes[0].originalBase64, "77u/ZXhhY3Rv");
  for (const item of [...copy.routes, ...copy.segments]) for (const field of ["original", "contentStored", "geometryLoaded", "summary", "bounds", "kind"]) assert.equal(Object.hasOwn(item, field), false, field);
  assert.deepEqual(copy.routes[0].tracks, [points]);
  assert.deepEqual(copy.segments[0].points, points);
  assert.equal(Object.hasOwn(copy.segments[0], "tracks"), false);
  assert.deepEqual(copy.draft, draft);
  assert.equal(copy.draftName, data.draftName);
  assert.equal(copy.routes[0].completed, true);
  assert.equal(data.routes[0].tracks[0].length, 1);
});
test("backup stops instead of offering a partial file if content fails", async () => {
  await assert.rejects(buildLibraryBackup({ routes: [{ id: "r" }], segments: [], draft: [], draftName: "x" }, async () => { throw new Error("changed revision"); }), /changed revision/);
});
