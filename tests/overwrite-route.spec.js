import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

async function state(page) {
  await expect(page.locator(".local-status > span")).toHaveText("Guardado en este navegador");
  return page.evaluate(async () => (await import("/src/utils/localStore.js")).loadWorkspace());
}
async function seed(page, { incomplete = false } = {}) {
  await page.goto("/");
  await state(page);
  await page.evaluate(async (onePoint) => {
    const store = await import("/src/utils/localStore.js");
    const { readGPXFile } = await import("/src/utils/gpxFiles.js");
    const data = await store.loadWorkspace();
    const xml = `<gpx version="1.1"><wpt lat="40.752" lon="-3.985"><name>Fuente</name><desc>Agua</desc></wpt><trk><name>Ruta inicial</name><desc>Notas</desc><trkseg><trkpt lat="40.752" lon="-3.99"><ele>900</ele></trkpt>${onePoint ? '<trkpt lat="40.752" lon="-3.99"><ele>900</ele></trkpt>' : '<trkpt lat="40.752" lon="-3.985"><ele>920</ele></trkpt><trkpt lat="40.752" lon="-3.98"><ele>950</ele></trkpt>'}</trkseg></trk></gpx>`;
    const route = await readGPXFile(new File([xml], "original.gpx"));
    Object.assign(route, { completed: true, author: "Autora", technicalDifficulty: 2, physicalDifficulty: 4 });
    data.routes = [route, { ...structuredClone(route), id: crypto.randomUUID(), name: "Otra ruta" }];
    data.segments = [{ id: crypto.randomUUID(), name: "Segmento inicial", points: structuredClone(route.tracks[0]), completed: true, author: "Autora", technicalDifficulty: 3, physicalDifficulty: 5, description: "Notas del segmento" }];
    data.draft = [];
    localStorage.setItem("tudagpx-routing-mode-v3", "free");
    await store.saveWorkspace(data);
  }, incomplete);
  await page.reload();
  return state(page);
}
async function send(page, kind = "route") {
  await page.getByRole("tab", { name: "Ver rutas", exact: true }).click();
  await page.getByRole("navigation", { name: "Biblioteca", exact: true }).getByRole("button", { name: kind === "route" ? /^Rutas/ : /^Segmentos/ }).click();
  await page.locator(`article[data-kind="${kind}"]`).first().getByRole("link").click();
  await page.getByRole("complementary", { name: "Detalle del recorrido" }).getByRole("button", { name: "Enviar al editor", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Editar", exact: true })).toHaveAttribute("aria-selected", "true");
  return state(page);
}
async function saveNew(page, name) {
  await page.getByRole("button", { name: "Guardar ruta", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Guardar ruta", exact: true });
  await dialog.getByLabel("Nombre de la ruta", { exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Guardar ruta", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  return state(page);
}
for (const width of [1440, 390]) {
for (const kind of ["route", "segment"]) {
  test(`sobreescritura ${kind} confirmada y cancelable, metadatos/otras rutas intactos ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 950 });
    const initial = await seed(page);
    await send(page, kind);
    await page.getByRole("button", { name: "Invertir trazado", exact: true }).click();
    const before = await state(page);
    const button = page.getByRole("button", { name: "Sobreescribir ruta", exact: true });
    await expect(button).toBeEnabled();
    const saveRect = await page.getByRole("button", { name: "Guardar ruta", exact: true }).boundingBox();
    const replaceRect = await button.boundingBox();
    expect(replaceRect.x).toBeGreaterThan(saveRect.x);
    expect(Math.abs(replaceRect.y - saveRect.y)).toBeLessThan(2);
    let message;
    page.once("dialog", async (dialog) => { message = dialog.message(); await dialog.dismiss(); });
    await button.click();
    expect(message).toContain("No se conservará una versión anterior");
    expect(message).toContain(kind === "route" ? "Ruta inicial" : "Segmento inicial");
    expect(await state(page)).toEqual(before);
    page.once("dialog", (dialog) => dialog.accept());
    await button.click();
    await expect(page.locator(".notice")).toContainText("sobrescrito");
    const saved = await state(page);
    const collection = kind === "route" ? "routes" : "segments";
    const original = initial[collection][0];
    const replaced = saved[collection][0];
    expect(replaced.id).toBe(original.id);
    expect(replaced.contentRevision).toBe(1);
    expect(kind === "route" ? replaced.tracks[0] : replaced.points).toEqual(before.draft[0].points);
    for (const field of ["name", "author", "description", "completed", "technicalDifficulty", "physicalDifficulty", "createdAt"]) expect(replaced[field]).toEqual(original[field]);
    expect(saved.routes).toHaveLength(initial.routes.length);
    expect(saved.segments).toHaveLength(initial.segments.length);
    if (kind === "route") expect(saved.routes[1]).toEqual(initial.routes[1]);
    expect(saved[kind === "route" ? "segments" : "routes"]).toEqual(initial[kind === "route" ? "segments" : "routes"]);
    expect(saved.draft[0].points).toEqual(before.draft[0].points);
    expect(saved.draft[0].overwriteTarget.revision).toBe(1);
    await page.screenshot({ path: info.outputPath(`overwrite-${kind}-${width}.png`) });
    await page.reload();
    await state(page);
    await page.getByRole("tab", { name: "Editar", exact: true }).click();
    await expect(button).toBeEnabled();
    await page.getByRole("tab", { name: "Ver rutas", exact: true }).click();
    await page.getByRole("navigation", { name: "Biblioteca", exact: true }).getByRole("button", { name: kind === "route" ? /^Rutas/ : /^Segmentos/ }).click();
    await page.getByRole("link", { name: original.name, exact: true }).click();
    const pending = page.waitForEvent("download");
    await page.getByRole("button", { name: "Descargar GPX", exact: true }).click();
    const downloaded = await pending;
    const bytes = await readFile(await downloaded.path());
    const parsed = await page.evaluate(async (xml) => (await import("/src/utils/workspace.js")).parseGPX(xml), bytes.toString("utf8"));
    expect(parsed.tracks[0]).toEqual(before.draft[0].points);
    if (kind === "route") expect(parsed.waypoints.map((point) => point.description)).toEqual(["Agua"]);
  });
}
}

test("copias antiguas no pueden sobrescribir una revisión nueva; guardar como nueva habilita su propio destino", async ({ page }) => {
  const original = await seed(page);
  await send(page);
  await send(page);
  await page.getByRole("button", { name: "Invertir trazado", exact: true }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Sobreescribir ruta", exact: true }).click();
  await expect(page.locator(".notice")).toContainText("sobrescrito");
  const replaced = await state(page);
  const tabs = page.getByRole("tablist", { name: "Rutas cargadas en el editor", exact: true }).getByRole("tab");
  await tabs.nth(0).click();
  const button = page.getByRole("button", { name: "Sobreescribir ruta", exact: true });
  await expect(button).toBeDisabled();
  await expect(button).toHaveAttribute("title", /otra copia/);
  const saved = await saveNew(page, "Copia independiente");
  expect(saved.routes).toHaveLength(3);
  expect(saved.routes[0]).toEqual(replaced.routes[0]);
  expect(saved.routes[1]).toEqual(original.routes[1]);
  await expect(button).toBeEnabled();
  await page.getByRole("button", { name: "Invertir trazado", exact: true }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await button.click();
  await expect(page.locator(".notice")).toContainText("Copia independiente");
  const final = await state(page);
  expect(final.routes).toHaveLength(3);
  expect(final.routes[0]).toEqual(replaced.routes[0]);
  expect(final.routes[2].id).toBe(saved.routes[2].id);
  expect(final.routes[2].contentRevision).toBe(1);
});

test("archivo externo no sobrescribe la biblioteca hasta guardarlo como nueva ruta", async ({ page }) => {
  const initial = await seed(page);
  const xml = Buffer.from(initial.routes[0].originalBase64, "base64").toString("utf8");
  await page.getByRole("tab", { name: "Editar", exact: true }).click();
  await page.evaluate((text) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([text], "externo.gpx", { type: "application/gpx+xml" }));
    document.querySelector(".workspace-map").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  }, xml);
  await expect(page.getByRole("tablist", { name: "Rutas cargadas en el editor", exact: true }).getByRole("tab")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Sobreescribir ruta", exact: true })).toBeDisabled();
  expect((await state(page)).routes).toEqual(initial.routes);
  const saved = await saveNew(page, "Externa guardada");
  expect(saved.routes).toHaveLength(3);
  await expect(page.getByRole("button", { name: "Sobreescribir ruta", exact: true })).toBeEnabled();
  expect(saved.draft[0].overwriteTarget.id).toBe(saved.routes[2].id);
});

test("sobreescribir comprueba GPX antes de confirmar: un recorrido sin distancia no modifica la biblioteca", async ({ page }) => {
  const initial = await seed(page, { incomplete: true });
  await send(page);
  let confirmations = 0;
  page.on("dialog", async (dialog) => { confirmations++; await dialog.dismiss(); });
  await page.getByRole("button", { name: "Sobreescribir ruta", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Revisión GPX", exact: true })).toBeVisible();
  expect(confirmations).toBe(0);
  expect((await state(page)).routes).toEqual(initial.routes);
});
