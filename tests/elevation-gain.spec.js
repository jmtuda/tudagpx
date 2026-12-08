import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

async function state(page) {
  await expect(page.locator(".local-status > span")).toHaveText("Guardado en este navegador");
  return page.evaluate(async () => (await import("/src/utils/localStore.js")).loadWorkspace());
}
for (const width of [1440, 390]) for (const [label, elevations, ascent] of [
  ["Llano con ruido sintético", Array.from({ length: 1001 }, (_, i) => 100 + i % 2), 0],
  ["Ascenso con ruido sintético", [100, 101, 100, 101, 100, 110, 109, 110, 120, 119, 120], 20],
]) test(`desnivel filtrado, original exacto y copia íntegra: ${label} ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 950 });
  const points = elevations.map((ele, i) => ({ lat: 40.75 + i / 100000, lon: -3.99, ele }));
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\r\n<gpx version="1.1"><trk><name>${label}</name><trkseg>${points.map(p => `<trkpt lat="${p.lat}" lon="${p.lon}"><ele>${p.ele}</ele></trkpt>`).join("")}</trkseg></trk></gpx>`;
  const bytes = Buffer.from(xml);
  await page.goto("/");
  await state(page);
  await page.locator("input[type=file]").first().setInputFiles({ name: "ruido-sintetico.gpx", mimeType: "application/gpx+xml", buffer: bytes });
  const rows = page.locator(".viewer-route-card");
  const row = rows.filter({ has: page.getByRole("link", { name: label, exact: true }) });
  await expect(row.locator(".metrics")).toContainText(`↗ ${ascent} m`);
  await expect(row.locator(".metrics")).toHaveAttribute("title", /umbral de 3 m/);
  await expect(page.locator(".elevation-route-metric").filter({ hasText: label })).toHaveAttribute("data-ascent", String(ascent));
  const before = await state(page);
  const original = before.routes.at(-1);
  expect(original.tracks[0].map(p => p.ele)).toEqual(elevations);
  expect(Buffer.from(original.originalBase64, "base64")).toEqual(bytes);
  await row.getByRole("link").click();
  await expect(page.locator(".detail-metrics")).toContainText(`↗ ${ascent} m`);
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Descargar GPX", exact: true }).click();
  expect(await readFile(await (await downloading).path())).toEqual(bytes);
  expect((await state(page)).routes).toEqual(before.routes);
  await page.getByRole("button", { name: "Enviar al editor", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Editar", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".elevation-route-metric")).toHaveAttribute("data-ascent", String(ascent));
  const edited = await state(page);
  expect(edited.routes).toEqual(before.routes);
  expect(edited.draft.filter(item => item.sourceRouteId === original.id).map(item => item.points)).toEqual(original.tracks);
  await page.getByRole("toolbar").getByRole("button", { name: "Guardar ruta", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Guardar ruta", exact: true });
  await dialog.getByLabel("Nombre de la ruta", { exact: true }).fill(`Copia ${label}`);
  await dialog.getByRole("button", { name: "Guardar ruta", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const saved = await state(page);
  expect(saved.routes.slice(0, before.routes.length)).toEqual(before.routes);
  expect(saved.routes.at(-1).tracks).toEqual(original.tracks);
  await page.reload();
  await state(page);
  const copied = page.locator(".viewer-route-card").filter({ has: page.getByRole("link", { name: `Copia ${label}`, exact: true }) });
  await expect(copied.locator(".metrics")).toContainText(`↗ ${ascent} m`);
  const after = await state(page);
  expect(after.routes.find(item => item.id === original.id)).toEqual(original);
});
