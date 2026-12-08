import assert from "node:assert/strict";
import { test } from "node:test";
import { compactLibraryItem, compactLibraryWorkspace } from "../src/utils/compactLibrary.js";
import { createRemoteStore } from "../src/utils/workspaceTransfer.js";
import { CURRENT_POLICY, emptyCloudWorkspace, createWorkspacePatch } from "../src/utils/workspacePatch.js";
import { stats } from "../src/utils/workspace.js";
import { originalText } from "../src/utils/gpxEncoding.js";
import { ELEVATION_METHOD } from "../src/utils/elevationGain.js";
const route = (id = "r") => ({ id, name: id, contentRevision: 0, description: "", waypoints: [], originalBase64: btoa("x".repeat(20000)), tracks: [Array.from({ length: 201 }, (_, i) => ({ lat: 40 + i / 10000, lon: -4, ele: i % 7 }))] });
function harness(count = 1, parts = 1) {
  const originals = Array.from({ length: count }, (_, i) => route(`r${i}`));
  let head = compactLibraryWorkspace({ ...emptyCloudWorkspace(), routes: originals }, { confirmed: true });
  let version = 1, stale = false, fail = false, stored;
  const requests = [];
  const cache = { load: async () => structuredClone(stored), save: async (_, v) => { stored = structuredClone(v); } };
  const fetcher = async (url, opts) => {
    requests.push({ url, ...opts });
    const q = new URL(url, "https://test.invalid").searchParams;
    if (q.has("item")) {
      if (stale) return Response.json({ error: "stale" }, { status: 409 });
      const item = originals.find((r) => r.id === q.get("item"));
      if (q.has("metadata")) return Response.json({ parts: 1, contentRevision: 0 });
      assert.equal(q.get("revision"), "0");
      const type = q.get("content");
      return Response.json({ chunk: JSON.stringify({ ...(type !== "original" ? { tracks: item.tracks } : {}), ...(type !== "geometry" ? { originalBase64: item.originalBase64 } : {}), name: "obsolete" }) });
    }
    if (q.has("metadata")) return Response.json({ version, parts, ownerId: "owner", policy: CURRENT_POLICY, partSize: 512000 });
    if (q.has("part")) {
      const text = JSON.stringify(head), n = Number(q.get("part"));
      // Long valid JSON whitespace permits regression coverage of 1482 fragments.
      const padded = text.padEnd(Math.max(text.length, parts), " ");
      const width = Math.ceil(padded.length / parts);
      return Response.json({ chunk: padded.slice(n * width, (n + 1) * width) || " " });
    }
    if (fail) throw new Error("offline");
    const body = JSON.parse(opts.body);
    assert.equal(body.policy, CURRENT_POLICY);
    for (const change of body.patch.routes || []) {
      let item = head.routes.find((r) => r.id === change.id);
      if (item) Object.assign(item, change.fields);
      else head.routes.push(compactLibraryItem({ id: change.id, ...change.fields }, { confirmed: true }));
    }
    Object.assign(head, body.patch.fields || {});
    return Response.json({ version: ++version });
  };
  return { remote: createRemoteStore(fetcher, { cache }), fetcher, cache, requests, originals,
    get stored() { return stored; }, set stored(v) { stored = v; }, set stale(v) { stale = v; }, set fail(v) { fail = v; } };
}
test("400 catalog entries start without geometry or assets; retain exact summaries", async () => {
  const h = harness(400); const data = await h.remote.load();
  assert.equal(data.routes.length, 400);
  assert.ok(h.requests.every((r) => !r.url.includes("item=")));
  for (const [i, item] of data.routes.entries()) {
    assert.equal(item.tracks, undefined);
    assert.deepEqual(item.summary, { ...stats(h.originals[i].tracks), elevationMethod: ELEVATION_METHOD });
    assert.equal(item.bounds.north, h.originals[i].tracks[0].at(-1).lat);
    assert.equal(item.originalBase64, undefined);
  }
  assert.equal(compactLibraryItem(h.originals[0]), h.originals[0]);
});
test("derived-metric version change refreshes an old summary without requesting geometry", async () => {
  const h = harness();
  const current = await h.remote.load();
  const cache = structuredClone(h.stored);
  cache.version = 0;
  cache.data.routes[0].summary.ascent = 9999;
  delete cache.data.routes[0].summary.elevationMethod;
  h.stored = cache;
  h.requests.length = 0;
  const refreshed = await createRemoteStore(h.fetcher, { cache: h.cache }).load();
  assert.deepEqual(refreshed, current);
  assert.equal(refreshed.routes[0].summary.elevationMethod, ELEVATION_METHOD);
  assert.ok(h.requests.some((request) => request.url.includes("part=")));
  assert.ok(h.requests.every((request) => !request.url.includes("item=")));
  assert.equal(h.stored.pending, null);
});
test("derived-metric version conflicts preserve pending names, geometry and exact bytes", async () => {
  const h = harness();
  const current = await h.remote.load();
  const cache = structuredClone(h.stored);
  cache.version = 0;
  cache.pending = { ...current, routes: [{ ...h.originals[0], name: "Trabajo pendiente de guardar" }] };
  const pending = structuredClone(cache.pending);
  h.stored = cache;
  h.requests.length = 0;
  const remote = createRemoteStore(h.fetcher, { cache: h.cache });
  const recovered = await remote.load();
  assert.deepEqual(recovered, pending);
  await assert.rejects(remote.save(recovered), /conflicto|otra pestaña|cambios/i);
  assert.deepEqual(h.stored.pending, pending);
  assert.equal(h.stored.pending.routes[0].originalBase64, pending.routes[0].originalBase64);
  assert.ok(h.requests.every((request) => !request.body));
});
test("1482 download parts are independent of upload limit, cold and cached", async () => {
  const h = harness(1, 1482); const data = await h.remote.load();
  h.requests.length = 0;
  const loaded = await createRemoteStore(h.fetcher, { cache: h.cache }).load();
  assert.deepEqual(loaded, data); assert.equal(h.requests.length, 1);
});
test("geometry requests coalesce, retain current metadata/kind and use 8-entry LRU", async () => {
  const h = harness(10), data = await h.remote.load();
  const item = { ...data.routes[0], kind: "route", name: "current" };
  const [a, b] = await Promise.all([h.remote.loadItem(item), h.remote.loadItem(item)]);
  assert.equal(a.name, "current"); assert.equal(a.kind, "route"); assert.equal(a.tracks[0].length, 201);
  assert.deepEqual(a, b); assert.equal(a.originalBase64, undefined);
  assert.equal(h.requests.filter((r) => r.url.includes("item=")).length, 2);
  await h.remote.loadItem(item); assert.equal(h.requests.length, 4);
  for (const r of data.routes.slice(1)) await h.remote.loadItem(r);
  const before = h.requests.length; await h.remote.loadItem(item);
  assert.equal(h.requests.length, before + 2);
});
test("metadata edits never retransmit assets; acknowledgement compacts new bytes and stops false queue", async () => {
  const h = harness(), data = await h.remote.load();
  const full = await h.remote.loadItem(data.routes[0], { full: true });
  data.routes[0] = { ...full, name: "renamed" };
  let saved = await h.remote.save(data);
  assert.deepEqual(JSON.parse(h.requests.at(-1).body).patch, { routes: [{ id: "r0", fields: { name: "renamed" } }] });
  assert.equal(h.stored.pending, null); assert.equal(saved.routes[0].originalBase64, undefined);
  data.routes.push(route("new")); h.fail = true;
  await assert.rejects(h.remote.save(data), /offline/);
  assert.equal(h.stored.pending.routes.at(-1).originalBase64, data.routes.at(-1).originalBase64);
  h.fail = false; saved = await h.remote.save(data);
  assert.equal(h.stored.pending, null); assert.equal(saved.routes.at(-1).originalBase64, undefined);
  const before = h.requests.length; await h.remote.save(data);
  assert.equal(h.requests.length, before);
});
test("stale item fails independently; legacy annotations request exact bytes without retaining XML", async () => {
  const h = harness(2), data = await h.remote.load(); h.stale = true;
  await assert.rejects(h.remote.loadItem(data.routes[0]), /ha cambiado/);
  h.stale = false; const legacy = { ...data.routes[1] }; delete legacy.waypoints;
  const result = await h.remote.loadItem(legacy);
  assert.equal(result.originalBase64, h.originals[1].originalBase64);
  assert.equal(result.original, undefined); assert.match(h.requests.at(-1).url, /content=full/);
});
test("invalid cached pending is never discarded or overwritten", async () => {
  const h = harness(); h.stored = { policy: "current-only-v1", version: 1, data: emptyCloudWorkspace(), pending: { broken: true } };
  const before = structuredClone(h.stored);
  await assert.rejects(h.remote.load(), /incompatible/); assert.deepEqual(h.stored, before);
});
test("legacy pending survives policy migration blocked; confirmed legacy cache compacts without download", async () => {
  const h = harness(); const data = { ...emptyCloudWorkspace(), routes: h.originals };
  h.stored = { policy: "current-only-v1", version: 1, data, pending: { ...data, draftName: "pending" } };
  assert.equal((await h.remote.load()).draftName, "pending");
  await assert.rejects(h.remote.save(h.stored.pending), /otra pestaña/);
  h.stored = { policy: "current-only-v1", version: 1, data, pending: null };
  h.requests.length = 0;
  const loaded = await createRemoteStore(h.fetcher, { cache: h.cache }).load();
  assert.equal(loaded.routes[0].originalBase64, undefined); assert.equal(h.requests.length, 1);
});
test("base64 decoding preserves BOM encodings without persisted XML; protected geometry is not replaced", () => {
  const bytes = Buffer.concat([Buffer.from([255,254]), Buffer.from('<gpx>ñ</gpx>', 'utf16le')]);
  assert.equal(originalText({ originalBase64: bytes.toString('base64') }), '<gpx>ñ</gpx>');
  const data = { ...emptyCloudWorkspace(), routes: [route()] };
  const changed = structuredClone(data); changed.routes[0].tracks[0][0].lat++;
  assert.throws(() => createWorkspacePatch(data, changed), /sobrescritura/);
});
test("explicit replacement may omit only derived catalog fields, preserves pending full content until ack", async () => {
  const h = harness(), initial = await h.remote.load();
  const next = structuredClone(initial), replacement = route("r0");
  replacement.contentRevision = 1;
  next.routes[0] = replacement;
  const patch = createWorkspacePatch(initial, next);
  assert.deepEqual(patch.replace, { routes: [{ id: "r0", revision: 0 }] });
  assert.equal(patch.routes[0].fields.originalBase64, replacement.originalBase64);
  const invalid = structuredClone(next); delete invalid.routes[0].description;
  assert.throws(() => createWorkspacePatch(initial, invalid), /quitar campos/);
  const saved = await h.remote.save(next);
  assert.equal(saved.routes[0].contentStored, true);
  assert.equal(saved.routes[0].originalBase64, undefined);
  assert.equal(h.stored.pending, null);
});
test("metadata changes reuse all unchanged cached geometries", async () => {
  const h = harness(2), data = await h.remote.load();
  await h.remote.loadItem(data.routes[0]); await h.remote.loadItem(data.routes[1]);
  data.routes[0].description = "edit"; await h.remote.save(data);
  const before = h.requests.length;
  await h.remote.loadItem(data.routes[1]); assert.equal(h.requests.length, before);
  await h.remote.loadItem(data.routes[0]); assert.equal(h.requests.length, before);
});
test("complete local items never fetch; original-only downloads are not retained", async () => {
  const h = harness(), data = await h.remote.load();
  const local = route(); assert.equal(await h.remote.loadItem(local, { full: true }), local);
  const before = h.requests.length;
  for (let i = 0; i < 2; i++) {
    const downloaded = await h.remote.loadItem(data.routes[0], { original: true });
    assert.equal(downloaded.originalBase64, h.originals[0].originalBase64);
    assert.equal(downloaded.tracks, undefined);
  }
  assert.equal(h.requests.length, before + 4);
});
test("independent download ceiling rejects oversized cold reads but preserves a valid warm cache", async () => {
  const data = emptyCloudWorkspace();
  let calls = 0;
  const fetcher = async () => { calls++; return Response.json({ version: 1, parts: 10001, ownerId: "owner", policy: CURRENT_POLICY }); };
  await assert.rejects(createRemoteStore(fetcher).load(), /límite de descarga/);
  assert.equal(calls, 1);
  const cache = { load: async () => ({ policy: CURRENT_POLICY, version: 1, data, pending: null }), save: async () => {} };
  assert.deepEqual(await createRemoteStore(fetcher, { cache }).load(), data);
  assert.equal(calls, 2);
  const remote = createRemoteStore(async () => Response.json({ parts: 10001, contentRevision: 0 }));
  await assert.rejects(remote.loadItem(compactLibraryItem(route(), { confirmed: true })), /demasiado grande/);
});
test("old preview caches recover pending metadata; conflicted pending bytes remain exportable", async () => {
  const h = harness();
  await h.remote.load();
  const cached = structuredClone(h.stored);
  cached.data.routes[0].tracks = h.originals[0].tracks;
  cached.pending = structuredClone(cached.data);
  cached.pending.routes[0].name = "Offline rename";
  h.stored = cached;
  const remote = createRemoteStore(h.fetcher, { cache: h.cache });
  const pending = await remote.load();
  await remote.save(pending);
  assert.deepEqual(JSON.parse(h.requests.at(-1).body).patch, { routes: [{ id: "r0", fields: { name: "Offline rename" } }] });
  const conflict = structuredClone(h.stored);
  conflict.version = 1;
  conflict.pending = structuredClone(conflict.data);
  conflict.pending.routes[0].originalBase64 = h.originals[0].originalBase64;
  h.stored = conflict;
  const blocked = createRemoteStore(h.fetcher, { cache: h.cache });
  const recovery = await blocked.load();
  await blocked.stage(recovery);
  await assert.rejects(blocked.save(recovery), /otra pestaña/);
  assert.equal(h.stored.pending.routes[0].originalBase64, h.originals[0].originalBase64);
});
