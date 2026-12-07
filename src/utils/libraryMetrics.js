import { stats } from "./workspace.js";

// Catalog summaries describe the complete trace, never its reduced map preview.
const measured = new WeakMap();
export function libraryMetrics(item) {
  if (item.summary && ["km", "ascent", "descent", "missing"].every((key) => Number.isFinite(item.summary[key])))
    return item.summary;
  const geometry = item.tracks || item.points;
  if (!geometry) return stats([]);
  if (!measured.has(geometry)) measured.set(geometry, stats(item.tracks || [item.points]));
  return measured.get(geometry);
}
