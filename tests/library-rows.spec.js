import { test, expect } from "@playwright/test";

for (const width of [1440, 390]) test(`lista sin cajetines y métricas en la misma línea ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 950 });
  await page.goto("/");
  await expect(page.locator(".local-status > span")).toHaveText("Guardado en este navegador");
  await page.evaluate(async () => {
    const store = await import("/src/utils/localStore.js");
    const data = await store.loadWorkspace();
    const points = [{ lat: 40.75, lon: -3.99, ele: 900 }, { lat: 40.76, lon: -3.98, ele: 1000 }];
    data.routes = Array.from({ length: 24 }, (_, i) => ({ id: `row-${i}`, name: i === 1 ? "Nombre muy largo del recorrido por todos los caminos de la sierra y sus alrededores" : `Camino ${String(i + 1).padStart(2, "0")}`, tracks: [points] }));
    data.segments = data.routes.map((item, i) => ({ id: `segment-row-${i}`, name: item.name, points }));
    await store.saveWorkspace(data);
  });
  await page.reload();
  await expect(page.locator(".local-status > span")).toHaveText("Guardado en este navegador");
  const before = await page.evaluate(async () => (await import("/src/utils/localStore.js")).loadWorkspace());
  for (const category of ["Rutas", "Segmentos"]) {
    await page.getByRole("navigation", { name: "Biblioteca", exact: true }).getByRole("button", { name: new RegExp(`^${category}`) }).click();
    const rows = page.locator(".viewer-route-card");
    await expect(rows).toHaveCount(24);
    const row = rows.first();
    const metrics = row.locator(".metrics");
    await expect(metrics).toHaveText(/\d+\.\d{2} km ·\s*↗ 100 m/);
    await expect(metrics).not.toContainText("subida");
    const geometry = await row.evaluate((node) => {
      const css = getComputedStyle(node);
      const name = node.querySelector("h3").getBoundingClientRect();
      const metrics = node.querySelector(".metrics").getBoundingClientRect();
      return { radius: css.borderRadius, borderTop: css.borderTopWidth, borderLeft: css.borderLeftWidth, shadow: css.boxShadow, height: node.getBoundingClientRect().height, nameY: name.y + name.height / 2, metricsY: metrics.y + metrics.height / 2, metricsX: metrics.x, nameRight: name.right, right: node.getBoundingClientRect().right, metricsRight: metrics.right };
    });
    expect(geometry.radius).toBe("0px");
    expect(geometry.borderTop).toBe("0px");
    expect(geometry.borderLeft).toBe("0px");
    expect(geometry.shadow).toBe("none");
    expect(geometry.height).toBeLessThanOrEqual(36);
    expect(Math.abs(geometry.nameY - geometry.metricsY)).toBeLessThan(2);
    expect(geometry.metricsX).toBeGreaterThanOrEqual(geometry.nameRight);
    expect(geometry.metricsRight).toBeLessThanOrEqual(geometry.right);
    const long = rows.nth(1).getByRole("link");
    await expect(long).toHaveAttribute("title", /Nombre muy largo/);
    expect(await long.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
    await row.getByRole("checkbox").check();
    await expect(row.locator(".color-mark")).toHaveCount(1);
    expect(await row.evaluate((node) => getComputedStyle(node).borderLeftWidth)).toBe("0px");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`rows-${category}-${width}.png`) });
    await row.getByRole("link").click();
    await expect(page.getByRole("complementary", { name: "Detalle del recorrido" })).toBeVisible();
    await page.getByRole("button", { name: "← Volver a la biblioteca", exact: true }).click();
  }
  expect(await page.evaluate(async () => (await import("/src/utils/localStore.js")).loadWorkspace())).toEqual(before);
});
