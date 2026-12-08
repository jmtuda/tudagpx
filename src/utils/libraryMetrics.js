import { stats } from "./workspace.js";
import { ELEVATION_METHOD, ELEVATION_GAIN_HELP } from "./elevationGain.js";

// Catalog summaries describe the complete trace, never its reduced map preview.
const measured = new WeakMap();
export function libraryMetrics(item) {
  const fullGeometry = !item.contentStored || item.geometryLoaded;
  if (item.summary && (item.summary.elevationMethod === ELEVATION_METHOD || !fullGeometry) && ["km", "ascent", "descent", "missing"].every((key) => Number.isFinite(item.summary[key])))
    return item.summary;
  const geometry = item.tracks || item.points;
  if (!geometry) return stats([]);
  if (!measured.has(geometry)) measured.set(geometry, { ...stats(item.tracks || [item.points]), elevationMethod: ELEVATION_METHOD });
  return measured.get(geometry);
}

export function libraryMetricsHelp(metrics) {
  const help = metrics.elevationMethod === ELEVATION_METHOD ? ELEVATION_GAIN_HELP
    : "Desnivel del cálculo anterior: pendiente de actualizar al sincronizar.";
  return help + (metrics.missing > 0 ? " Elevación parcial." : "");
}
