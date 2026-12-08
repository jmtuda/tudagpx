import { stats } from "./workspace.js";
import { ELEVATION_METHOD } from "./elevationGain.js";

export function libraryBounds(tracks) {
  let north = -Infinity, south = Infinity, east = -Infinity, west = Infinity;
  for (const track of tracks) for (const p of track) {
    north = Math.max(north, p.lat); south = Math.min(south, p.lat);
    east = Math.max(east, p.lon); west = Math.min(west, p.lon);
  }
  return { north, south, east, west };
}
// confirmed is ONLY for a server-acknowledged asset, never a pending import.
export function compactLibraryItem(item, { confirmed = false } = {}) {
  if (!item.contentStored && !confirmed) return item;
  const segment = item.kind === "segment" || Array.isArray(item.points);
  const tracks = segment ? [item.points] : item.tracks;
  const fullGeometry = !item.contentStored || item.geometryLoaded;
  const { original: _original, originalBase64: _bytes, geometryLoaded: _loaded, kind: _kind, tracks: _tracks, points: _points, ...metadata } = item;
  const result = {
    ...metadata,
    contentStored: true,
    summary: item.summary?.elevationMethod === ELEVATION_METHOD || (!fullGeometry && item.summary)
      ? item.summary : { ...stats(tracks), elevationMethod: ELEVATION_METHOD },
    bounds: item.bounds || libraryBounds(tracks),
  };
  return result;
}
export function compactLibraryWorkspace(data, options) {
  return {
    ...data,
    routes: data.routes.map((item) => compactLibraryItem(item, options)),
    segments: data.segments.map((item) => compactLibraryItem(item, options)),
  };
}
// Compact only identities/revisions already confirmed, preserving new pending bytes.
export function normalizeConfirmedLibrary(data, confirmed) {
  const result = { ...data };
  for (const collection of ["routes", "segments"]) {
    const known = new Map(confirmed[collection].map((item) => [item.id, item]));
    result[collection] = data[collection].map((item) => {
      const old = known.get(item.id);
      if (!old?.contentStored || (old.contentRevision ?? 0) !== (item.contentRevision ?? 0)) return item;
      return compactLibraryItem({ ...item, contentStored: true, geometryLoaded: false, summary: old.summary, bounds: old.bounds }, { confirmed: true });
    });
  }
  return result;
}
