// An explicit noise threshold, not Garmin's proprietary calculation.
// Elevation samples are read only: tracks, GPX bytes and the profile stay intact.
export const ELEVATION_THRESHOLD_METERS = 3;
export const ELEVATION_METHOD = "hysteresis-3m-v1";
export const ELEVATION_GAIN_HELP = "Desnivel acumulado filtrado con umbral de 3 m para reducir el ruido de altitud. No modifica las alturas ni los puntos del GPX.";

export function elevationGain(tracks, threshold = ELEVATION_THRESHOLD_METERS) {
  if (!Number.isFinite(threshold) || threshold <= 0)
    throw new Error("El umbral de desnivel debe ser positivo.");
  let ascent = 0, descent = 0;
  for (const points of tracks) {
    let initialized = false, direction = 0, low = 0, high = 0, anchor = 0, extreme = 0;
    function finishRun() {
      if (direction === 1) ascent += extreme - anchor;
      if (direction === -1) descent += anchor - extreme;
      initialized = false;
      direction = 0;
    }
    for (const point of points) {
      const elevation = point.ele;
      if (!Number.isFinite(elevation)) { finishRun(); continue; }
      if (!initialized) {
        initialized = true;
        low = high = anchor = extreme = elevation;
      } else if (direction === 0) {
        low = Math.min(low, elevation);
        high = Math.max(high, elevation);
        if (elevation - low >= threshold) {
          direction = 1; anchor = low; extreme = elevation;
        } else if (high - elevation >= threshold) {
          direction = -1; anchor = high; extreme = elevation;
        }
      } else if (direction === 1) {
        extreme = Math.max(extreme, elevation);
        if (extreme - elevation >= threshold) {
          ascent += extreme - anchor;
          direction = -1; anchor = extreme; extreme = elevation;
        }
      } else {
        extreme = Math.min(extreme, elevation);
        if (elevation - extreme >= threshold) {
          descent += anchor - extreme;
          direction = 1; anchor = extreme; extreme = elevation;
        }
      }
    }
    finishRun();
  }
  return { ascent, descent };
}
