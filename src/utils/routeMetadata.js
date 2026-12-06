// Pure schema helpers shared by browser imports and the server; no DOM required.
export function validateRouteMetadata(item) {
  if (
    (item.completed !== undefined && typeof item.completed !== "boolean") ||
    (item.description !== undefined && typeof item.description !== "string") ||
    (item.author !== undefined && typeof item.author !== "string") ||
    ["technicalDifficulty", "physicalDifficulty"].some((field) =>
      item[field] !== undefined && item[field] !== null &&
      (!Number.isInteger(item[field]) || item[field] < 1 || item[field] > 5)) ||
    (item.contentRevision !== undefined &&
      (!Number.isSafeInteger(item.contentRevision) || item.contentRevision < 0))
  ) throw new Error("Metadatos de trazado inválidos.");
  return item;
}

export function validateOverwriteTarget(target) {
  if (target === undefined || target === null) return;
  if (typeof target !== "object" || Array.isArray(target) ||
    Object.keys(target).some((key) => !["collection", "id", "revision"].includes(key)) ||
    !["routes", "segments"].includes(target.collection) ||
    typeof target.id !== "string" || !target.id.trim() ||
    !Number.isSafeInteger(target.revision) || target.revision < 0)
    throw new Error("Destino de sobrescritura inválido.");
}
