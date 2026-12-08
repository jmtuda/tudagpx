import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { ELEVATION_METHOD } from "../src/utils/elevationGain.js";

// Synthetic browser transport fixture, not a claim about production sign-in.
async function catalogFixture(page, count = 400) {
  const points = Array.from({ length: 8000 }, (_, i) => ({ lat: 40.75 + i * 0.000002, lon: -3.99 + i * 0.000003, ele: 900 + i % 20 }));

  const original = '<?xml version="1.0" encoding="UTF-8"?>\r\n<gpx version="1.1"><trk><name>Exacto ñ 🚲</name><trkseg>' + points.map((p) => `<trkpt lat="${p.lat}" lon="${p.lon}"><ele>${p.ele}</ele></trkpt>`).join("") + '</trkseg></trk></gpx>';
  const originalBase64 = Buffer.from(original).toString("base64");
  const summary = { km: 42.42, ascent: 1100, descent: 900, missing: 0, elevationMethod: ELEVATION_METHOD };
  const data = { schema: 1, routes: Array.from({ length: count }, (_, i) => ({ id: `lazy-${i}`, name: `Ruta ${String(i).padStart(3, "0")}`, filename: `${i}.gpx`, contentRevision: 0, contentStored: true, summary, bounds: { north: 40.77, south: 40.75, west: -3.99, east: -3.96 }, completed: false, description: "Notas", author: "Autora", technicalDifficulty: null, physicalDifficulty: null, waypoints: [] })), segments: [], draft: [{ id: "pending", name: "Trabajo previo", points: points.slice(0, 3) }], draftName: "Trabajo", projects: [] };
  let version = 10;
  const requests = [], writes = [];
  await page.route(/\/src\/utils\/cloudStore\.js(?:\?|$)/, async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const replacement = source.replace(/const cloudEnabled = [^;\n]+;/, "const cloudEnabled = true;");
    expect(replacement).not.toBe(source);
    await route.fulfill({ response, body: replacement });
  });
  await page.route("**/api/session", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/workspace**", async (route) => {
    const request = route.request();
    const params = new URL(request.url()).searchParams;
    if (request.method() === "PUT") {
      const body = request.postDataJSON();
      writes.push(body);
      if (body.patch?.fields) Object.assign(data, body.patch.fields);
      for (const collection of ["routes", "segments"])
        for (const change of body.patch?.[collection] || []) Object.assign(data[collection].find((item) => item.id === change.id), change.fields);
      return route.fulfill({ json: { version: ++version } });
    }
    if (params.has("item")) {
      const id = params.get("item"), content = params.get("content");
      requests.push({ id, content, metadata: params.has("metadata") });
      const value = params.get("collection") === "segments" ? { points: points.slice(0, 7) }
        : content === "original" ? { originalBase64 } : content === "full" ? { originalBase64, tracks: [points] } : { tracks: [points] };
      const text = JSON.stringify(value);
      if (params.has("metadata")) return route.fulfill({ json: { parts: Math.ceil(text.length / 512000), contentRevision: 0, partSize: 512000 } });
      const part = Number(params.get("part"));
      return route.fulfill({ json: { chunk: text.slice(part * 512000, (part + 1) * 512000) } });
    }
    const text = JSON.stringify(data);
    if (params.has("metadata")) return route.fulfill({ json: { version, ownerId: "fixture-owner", policy: "compact-library-v2", parts: Math.ceil(text.length / 512000), partSize: 512000 } });
    const part = Number(params.get("part"));
    return route.fulfill({ json: { chunk: text.slice(part * 512000, (part + 1) * 512000) } });
  });
  return { requests, writes, data, original, points };
}

for (const width of [1440, 390]) test(`400 rutas: catálogo ligero, carga por selección y editor completo ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 950 });
  const fixture = await catalogFixture(page);
  const start = performance.now();
  await page.goto("/");
  await expect(page.locator(".viewer-route-card")).toHaveCount(400);
  const startupMs = performance.now() - start;
  await expect(page.locator(".local-status > span")).toHaveText("Guardado en Neon");
  expect(fixture.requests).toHaveLength(0);
  await expect(page.locator("path.viewer-route-reference, path.viewer-route-selected")).toHaveCount(0);
  const bytes = Buffer.byteLength(JSON.stringify(fixture.data));
  expect(bytes).toBeLessThan(3_000_000);
  await info.attach("catalog-performance", { body: JSON.stringify({ routes: 400, startupMs, catalogBytes: bytes, startupAssetRequests: fixture.requests.length }), contentType: "application/json" });
  console.log(JSON.stringify({ syntheticCatalog: 400, width, startupMs: Math.round(startupMs), catalogBytes: bytes, initialAssetRequests: fixture.requests.length }));
  const first = page.locator(".viewer-route-card").first();
  await expect(first).toContainText("42.42 km");
  await first.getByRole("checkbox").check();
  await expect.poll(() => fixture.requests.filter((r) => r.content === "geometry").length).toBeGreaterThan(0);
  expect(new Set(fixture.requests.map((r) => r.id))).toEqual(new Set(["lazy-0"]));
  await first.getByRole("link").click();
  const line = page.locator("path.viewer-route-selected");
  await expect(line).toHaveCount(1);
  expect(await line.evaluate((path) => (path.getAttribute("d").match(/[ML]/g) || []).length)).toBe(8000);
  const panel = page.getByRole("complementary", { name: "Detalle del recorrido" });
  await panel.getByRole("button", { name: "Enviar al editor", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Editar", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => page.evaluate(async () => (await (await import("/src/utils/localStore.js")).loadWorkspace()).draft.at(-1)?.points.length)).toBe(8000);
  const saved = await page.evaluate(async () => (await import("/src/utils/localStore.js")).loadWorkspace());
  expect(saved.draft[0].id).toBe("pending");
  expect(saved.routes[0].tracks).toBeUndefined();
  expect(saved.routes.every((r) => !r.original && !r.originalBase64)).toBe(true);
  await page.screenshot({ path: info.outputPath(`lazy-400-${width}.png`) });
});

test("metadata edits do not fetch originals; GPX download remains byte-exact", async ({ page }) => {
  const fixture = await catalogFixture(page, 2);
  await page.goto("/");
  await page.locator(".viewer-route-card").first().getByRole("link").click();
  const panel = page.getByRole("complementary", { name: "Detalle del recorrido" });
  await panel.getByRole("button", { name: "Editar datos", exact: true }).click();
  await panel.getByLabel("Nombre", { exact: true }).fill("Nombre cambiado");
  await panel.getByRole("button", { name: "Guardar datos", exact: true }).click();
  await expect(page.locator(".local-status > span")).toHaveText("Guardado en Neon");
  expect(fixture.requests.some((r) => r.content === "original" || r.content === "full")).toBe(false);
  expect(fixture.writes).toHaveLength(1);
  expect(fixture.writes[0].patch.routes).toEqual([{ id: "lazy-0", fields: { name: "Nombre cambiado" } }]);
  const waiting = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Descargar GPX", exact: true }).click();
  const downloaded = await waiting;
  expect(await readFile(await downloaded.path(), "utf8")).toBe(fixture.original);
  expect(new Set(fixture.requests.map((r) => r.id))).toEqual(new Set(["lazy-0"]));
});

test("complete cloud backup includes full routes and segments without inventing original files", async ({ page }) => {
  const fixture = await catalogFixture(page, 1);
  fixture.data.segments.push({ id: "segment-1", name: "Segmento", points: fixture.points.slice(0, 2), contentStored: true, contentRevision: 0, description: "", waypoints: [], summary: fixture.data.routes[0].summary, bounds: fixture.data.routes[0].bounds });
  await page.goto("/");
  await expect(page.locator(".local-status > span")).toHaveText("Guardado en Neon");
  await page.getByRole("button", { name: "Copias de seguridad", exact: true }).click();
  const waiting = page.waitForEvent("download");
  await page.getByRole("button", { name: "Descargar copia completa", exact: true }).click();
  const downloaded = await waiting;
  const copy = JSON.parse(await readFile(await downloaded.path(), "utf8"));
  expect(copy.routes[0].tracks[0]).toEqual(fixture.points);
  expect(Buffer.from(copy.routes[0].originalBase64, "base64").toString("utf8")).toBe(fixture.original);
  expect(copy.routes[0].original).toBeUndefined();
  expect(copy.routes[0].contentStored).toBeUndefined();
  expect(copy.segments[0].points).toEqual(fixture.points.slice(0, 7));
  expect(copy.segments[0].originalBase64).toBeUndefined();
  expect(copy.segments[0].tracks).toBeUndefined();
  expect(copy.draft).toEqual(fixture.data.draft);
});
