import test from "node:test";
import assert from "node:assert/strict";
import { replacementContext, replaceLibraryRoute, linkReplacementTarget } from "../src/utils/routeReplacement.js";

function fixture() {
  const points = [{ lat: 40.75, lon: -3.99, ele: 900 }, { lat: 40.751, lon: -3.98, ele: 920 }];
  const route = { id: "route", name: "Actual", createdAt: "2020-01-01", author: "Autora", completed: true, technicalDifficulty: 2, physicalDifficulty: 4, description: "Notas actuales", original: "<gpx/>", originalBase64: "", tracks: [points] };
  return { schema: 1, routes: [route, { ...structuredClone(route), id: "other" }], segments: [{ id: "segment", name: "Segmento", points }], draft: [{ id: "a", editorRouteId: "file", sourceRouteId: "route", name: "Copia", points: structuredClone(points) }, { id: "b", editorRouteId: "independent", sourceRouteId: "route", name: "Otra copia", points: structuredClone(points) }], projects: [], draftName: "Prueba" };
}
function parsed() {
  return { original: '<gpx version="1.1"><trk><trkseg><trkpt lat="41" lon="-4"/><trkpt lat="42" lon="-4"/></trkseg></trk></gpx>', originalBase64: "bmV3", filename: "Actual.gpx", tracks: [[{ lat: 41, lon: -4, ele: null }, { lat: 42, lon: -4, ele: null }]], waypoints: [{ id: "waypoint", lat: 41, lon: -4, ele: null, name: "Fuente", description: "Agua" }] };
}
test("legacy copies infer revision zero, explicit null detaches split/new files", () => {
  const data = fixture();
  assert.deepEqual(replacementContext(data, "a").target, { collection: "routes", id: "route", revision: 0 });
  data.draft[0].overwriteTarget = null;
  assert.match(replacementContext(data, "a").reason, /primero como nueva/);
  delete data.draft[0].overwriteTarget;
  data.routes[0].contentRevision = 1;
  assert.match(replacementContext(data, "a").reason, /otra copia/);
  data.routes = [];
  assert.match(replacementContext(data, "a").reason, /ya no/);
});
test("replacement preserves identity, insertion date and metadata; independent copies stay intact", () => {
  const data = fixture();
  const snapshot = structuredClone(data);
  const { target } = replacementContext(data, "a");
  const output = parsed();
  const next = replaceLibraryRoute(data, { activeId: "a", target, parsed: output, updatedAt: "synthetic timestamp" });
  assert.deepEqual(data, snapshot);
  for (const key of ["id", "name", "createdAt", "author", "description", "completed", "technicalDifficulty", "physicalDifficulty"]) assert.deepEqual(next.routes[0][key], data.routes[0][key]);
  for (const key of ["tracks", "waypoints", "original", "originalBase64", "filename"]) assert.deepEqual(next.routes[0][key], output[key]);
  assert.equal(next.routes[0].contentRevision, 1);
  assert.deepEqual(next.routes[1], data.routes[1]);
  assert.deepEqual(next.segments, data.segments);
  assert.deepEqual(next.draft[1], data.draft[1]);
  assert.deepEqual(next.draft[0].points, data.draft[0].points);
  assert.equal(replacementContext(next, "a").target.revision, 1);
  assert.match(replacementContext(next, "b").reason, /otra copia/);
  const again = replaceLibraryRoute(next, { activeId: "a", target: replacementContext(next, "a").target, parsed: output, updatedAt: "another synthetic timestamp" });
  assert.equal(again.routes[0].contentRevision, 2);
});
test("stale or changed targets cannot overwrite; multi-track segment replacement is blocked", () => {
  const data = fixture();
  const { target } = replacementContext(data, "a");
  assert.throws(() => replaceLibraryRoute(data, { activeId: "a", target: { ...target, revision: 5 }, parsed: parsed() }), /destino/);
  data.draft[0] = { ...data.draft[0], sourceRouteId: undefined, sourceId: "segment" };
  const segmentTarget = replacementContext(data, "a").target;
  assert.equal(segmentTarget.collection, "segments");
  assert.throws(() => replaceLibraryRoute(data, { activeId: "a", target: segmentTarget, parsed: { ...parsed(), tracks: [parsed().tracks[0], parsed().tracks[0]] } }), /varios tramos/);
  data.draft.push({ ...data.draft[0], id: "a2" });
  assert.match(replacementContext(data, "a").reason, /solo admite/);
});
test("new saved route links only its own working elements, without touching geometry", () => {
  const data = fixture();
  const target = { collection: "routes", id: "new-route", revision: 0 };
  const next = linkReplacementTarget(data.draft, ["a"], target);
  assert.deepEqual(next[0], { ...data.draft[0], overwriteTarget: target });
  assert.equal(next[1], data.draft[1]);
  assert.equal(data.draft[0].overwriteTarget, undefined);
});
