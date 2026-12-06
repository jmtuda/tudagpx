import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

// Deliberately small, local-only fixtures. No authentication or Neon access.
const original = '<?xml version="1.0" encoding="UTF-8"?>\r\n<gpx version="1.1"><wpt lat="40.75" lon="-3.99"><name>Peña ñ 🚲</name><desc>Agua &amp; sombra</desc></wpt><trk><name>Original</name><trkseg><trkpt lat="40.75" lon="-3.99"><ele>900</ele></trkpt><trkpt lat="40.75" lon="-3.98"><ele>950</ele></trkpt></trkseg></trk></gpx>';
const detail = (page) => page.getByRole("complementary", { name: "Detalle del recorrido", exact: true });
async function state(page) {
  await expect(page.locator(".local-status > span")).toHaveText("Guardado en este navegador");
  return page.evaluate(async () => (await import("/src/utils/localStore.js")).loadWorkspace());
}
async function seed(page) {
  await page.goto("/");
  await state(page);
  await page.evaluate(async (xml) => {
    const store = await import("/src/utils/localStore.js");
    const data = await store.loadWorkspace();
    const points = [{ lat: 40.75, lon: -3.99, ele: 900 }, { lat: 40.75, lon: -3.98, ele: 950 }];
    const common = { original: xml, originalBase64: btoa(String.fromCharCode(...new TextEncoder().encode(xml))), filename: "metadata.gpx", waypoints: [{ id: "water", lat: 40.75, lon: -3.99, name: "Peña ñ 🚲", description: "Agua & sombra" }] };
    data.routes = [{ ...common, id: "metadata-route", name: "Ruta legacy", tracks: [points] }];
    data.segments = [{ ...common, id: "metadata-segment", name: "Segmento legacy", points }];
    data.draft = [{ id: "prior-work", name: "Trabajo previo", points, editorRouteId: "prior-file", editorRouteName: "Trabajo previo" }];
    await store.saveWorkspace(data);
  }, original);
  await page.reload();
  return state(page);
}
async function category(page, kind) {
  await page.getByRole("navigation", { name: "Biblioteca", exact: true }).getByRole("button", { name: kind === "route" ? /^Rutas/ : /^Segmentos/ }).click();
}
for (const width of [1440, 390]) {
  for (const kind of ["route", "segment"]) {
    test(`ficha limpia y metadatos completos ${kind} ${width}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 950 });
      const before = await seed(page);
      await category(page, kind);
      const collection = kind === "route" ? "routes" : "segments";
      const card = page.locator("article.viewer-route-card");
      await card.getByRole("checkbox").check();
      await expect(card.getByRole("button")).toHaveCount(0);
      await expect(card.locator(".completion-badge,.card-description,.catalog-actions")).toHaveCount(0);
      await expect(page.locator("#library-panel .sidebar-footer")).toHaveCount(0);
      await expect(detail(page)).toHaveCount(0);
      await card.getByRole("link").click();
      const panel = detail(page);
      await expect(panel).toContainText("Sin autor");
      for (const label of ["Dificultad técnica", "Dificultad física"]) await expect(panel.getByRole("group", { name: label })).toContainText("Sin valorar");
      await expect(panel.getByRole("button", { name: "Editar nombre", exact: true })).toHaveCount(0);
      const badge = await panel.locator(".completion-badge").boundingBox();
      for (const label of ["Enviar al editor", "Descargar GPX", "Editar datos", "Borrar"]) {
        const button = panel.getByRole("button", { name: label, exact: true });
        await expect(button).toHaveAttribute("title", label);
        await expect(button.locator("svg")).toHaveCount(1);
        expect(await button.innerText()).toBe("");
        const box = await button.boundingBox();
        expect(Math.abs((box.y + box.height / 2) - (badge.y + badge.height / 2))).toBeLessThan(2);
      }
      await expect(panel.getByRole("region", { name: "Waypoints del recorrido" })).toContainText("Peña ñ 🚲");
      await panel.getByRole("button", { name: "Editar datos", exact: true }).click();
      await panel.getByLabel("Nombre", { exact: true }).fill("Cancelado");
      await panel.getByLabel("Autor", { exact: true }).fill("No guardar");
      await panel.getByLabel("Dificultad técnica", { exact: true }).selectOption("5");
      await panel.getByRole("button", { name: "Cancelar cambios" }).click();
      expect((await state(page))[collection]).toEqual(before[collection]);
      await panel.getByRole("button", { name: "Editar datos", exact: true }).click();
      await expect(panel.getByLabel("Nombre", { exact: true })).toHaveValue(before[collection][0].name);
      await expect(panel.getByLabel("Autor", { exact: true })).toHaveValue("");
      await expect(panel.getByLabel("Dificultad técnica", { exact: true })).toHaveValue("");
      await panel.getByLabel("Nombre", { exact: true }).fill("   ");
      await expect(panel.getByRole("button", { name: "Guardar datos", exact: true })).toBeDisabled();
      const name = `${kind} Peña ñ 🚲`;
      const description = 'Notas <script>window.__metadataExecuted=true</script> & sombra\n' + "Descripción extensa. ".repeat(300);
      await panel.getByLabel("Nombre", { exact: true }).fill(`  ${name}  `);
      await panel.getByLabel("Realizada", { exact: true }).check();
      await panel.getByLabel("Descripción", { exact: true }).fill(description);
      await panel.getByLabel("Autor", { exact: true }).fill("Autora ñ 🚲");
      await panel.getByLabel("Dificultad técnica", { exact: true }).selectOption({ label: "2 · Baja" });
      await panel.getByLabel("Dificultad física", { exact: true }).selectOption({ label: "5 · Muy alta" });
      await panel.getByRole("button", { name: "Guardar datos", exact: true }).click();
      await expect(panel.getByRole("heading", { name, exact: true })).toBeVisible();
      await expect(panel.getByRole("group", { name: "Dificultad técnica" })).toContainText("2 de 5 · Baja");
      await expect(panel.getByRole("group", { name: "Dificultad física" })).toContainText("5 de 5 · Muy alta");
      await expect(panel.locator(".completion-badge")).toHaveText("✓ Realizada");
      expect(await page.evaluate(() => window.__metadataExecuted)).toBeUndefined();
      const saved = await state(page);
      expect(saved[collection][0]).toEqual({ ...before[collection][0], name, completed: true, description, author: "Autora ñ 🚲", technicalDifficulty: 2, physicalDifficulty: 5 });
      expect(saved.draft).toEqual(before.draft);
      expect(saved[kind === "route" ? "segments" : "routes"]).toEqual(before[kind === "route" ? "segments" : "routes"]);
      await page.reload();
      await state(page);
      await expect(detail(page).getByRole("heading", { name, exact: true })).toBeVisible();
      // Capture the compact metadata panel before the intentionally long description.
      await detail(page).locator(".detail-difficulties").screenshot({ path: info.outputPath(`ratings-${kind}-${width}.png`) });
      if (kind === "route") {
        const downloading = page.waitForEvent("download");
        await detail(page).getByRole("button", { name: "Descargar GPX", exact: true }).click();
        expect(await readFile(await (await downloading).path(), "utf8")).toBe(original);
      }
      await detail(page).getByRole("button", { name: "Editar datos", exact: true }).click();
      await detail(page).getByLabel("Dificultad técnica", { exact: true }).selectOption("");
      await detail(page).getByLabel("Dificultad física", { exact: true }).selectOption("");
      await detail(page).getByRole("button", { name: "Guardar datos", exact: true }).click();
      const unrated = await state(page);
      expect(unrated[collection][0].technicalDifficulty).toBeNull();
      expect(unrated[collection][0].physicalDifficulty).toBeNull();
    });
  }
  test(`contrato aislado de componente ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 950 });
    await page.goto("/");
    await page.evaluate(async () => {
      const { default: React } = await import("/node_modules/.vite/deps/react.js");
      const { default: ReactDOM } = await import("/node_modules/.vite/deps/react-dom_client.js");
      const { createRoot } = ReactDOM;
      const { RouteDetails } = await import("/src/components/RouteDetails.jsx");
      const fixture = document.createElement("div");
      fixture.id = "metadata-component-fixture";
      fixture.className = "local-app";
      fixture.style.cssText = "position:fixed;inset:0;z-index:10000;background:white;overflow:auto";
      document.body.appendChild(fixture);
      const item = { id: "isolated", name: "Ruta aislada", tracks: [[{ lat: 40.75, lon: -3.99, ele: 900 }, { lat: 40.75, lon: -3.98, ele: 950 }]], kind: "route" };
      const root = createRoot(fixture);
      window.__fixtureItem = item;
      const render = () => root.render(React.createElement(RouteDetails, { item: window.__fixtureItem, onBack() {}, onSend() {}, onDelete() {}, onDownload() {}, onSave(metadata) { window.__fixtureSaved = metadata; window.__fixtureItem = { ...window.__fixtureItem, ...metadata }; render(); } }));
      render();
    });
    const panel = page.locator("#metadata-component-fixture .route-details");
    await expect(panel).toContainText("Sin autor");
    await panel.getByRole("button", { name: "Editar datos", exact: true }).click();
    await panel.getByLabel("Nombre", { exact: true }).fill("Cancelado");
    await panel.getByRole("button", { name: "Cancelar cambios" }).click();
    await panel.getByRole("button", { name: "Editar datos", exact: true }).click();
    await expect(panel.getByLabel("Nombre", { exact: true })).toHaveValue("Ruta aislada");
    await panel.getByLabel("Nombre", { exact: true }).fill("  Ruta ñ 🚲  ");
    await panel.getByLabel("Autor", { exact: true }).fill("Autora ñ");
    await panel.getByLabel("Realizada", { exact: true }).check();
    await panel.getByLabel("Descripción", { exact: true }).fill("Texto <literal> & Unicode ñ");
    await panel.getByLabel("Dificultad técnica", { exact: true }).selectOption("2");
    await panel.getByLabel("Dificultad física", { exact: true }).selectOption("5");
    await panel.getByRole("button", { name: "Guardar datos", exact: true }).click();
    expect(await page.evaluate(() => window.__fixtureSaved)).toEqual({ name: "Ruta ñ 🚲", author: "Autora ñ", completed: true, description: "Texto <literal> & Unicode ñ", technicalDifficulty: 2, physicalDifficulty: 5 });
    await expect(panel.getByRole("group", { name: "Dificultad técnica" })).toContainText("2 de 5 · Baja");
    await expect(panel.getByRole("group", { name: "Dificultad física" })).toContainText("5 de 5 · Muy alta");
    const badge = await panel.locator(".completion-badge").boundingBox();
    for (const label of ["Enviar al editor", "Descargar GPX", "Editar datos", "Borrar"]) {
      const box = await panel.getByRole("button", { name: label, exact: true }).boundingBox();
      expect(Math.abs((box.y + box.height / 2) - (badge.y + badge.height / 2))).toBeLessThan(2);
    }
    await panel.locator(".route-details-content").evaluate((node) => { node.scrollTop = 0; });
    await panel.screenshot({ path: info.outputPath(`component-${width}.png`) });
  });
}
