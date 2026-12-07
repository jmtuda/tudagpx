const groupKey = (element) => element.editorRouteId || element.id;
const revisionOf = (item) => item.contentRevision ?? 0;

// A working copy can only replace the particular library revision it opened.
// A missing target supports old drafts; explicit null detaches new split files.
export function replacementContext(data, activeId) {
  const active = data.draft.find((element) => element.id === activeId);
  if (!active) return { reason: "Selecciona un trazado del editor." };
  const elements = data.draft.filter((element) => groupKey(element) === groupKey(active));
  const inferred = (element) => element.sourceRouteId
    ? { collection: "routes", id: element.sourceRouteId, revision: 0 }
    : element.sourceId ? { collection: "segments", id: element.sourceId, revision: 0 } : null;
  const target = active.overwriteTarget === undefined ? inferred(active) : active.overwriteTarget;
  if (!target || !["routes", "segments"].includes(target.collection))
    return { reason: "Guarda primero como nueva ruta para poder sobrescribirla." };
  const item = data[target.collection].find((entry) => entry.id === target.id);
  if (!item) return { reason: "El recorrido de origen ya no está en la biblioteca. Guarda una ruta nueva." };
  if (target.revision !== revisionOf(item))
    return { reason: "El recorrido fue sobrescrito desde otra copia. Abre una copia actual o guarda una ruta nueva." };
  if (!Number.isSafeInteger(target.revision) || target.revision >= Number.MAX_SAFE_INTEGER)
    return { reason: "No se puede incrementar la revisión de este recorrido. Guarda una ruta nueva." };
  if (elements.some((element) => {
    const candidate = element.overwriteTarget === undefined ? inferred(element) : element.overwriteTarget;
    return !candidate || candidate.id !== target.id || candidate.collection !== target.collection || candidate.revision !== target.revision;
  })) return { reason: "El archivo mezcla procedencias distintas. Guarda una ruta nueva." };
  if (target.collection === "segments" && elements.length !== 1)
    return { reason: "Un segmento solo admite un tramo. Guarda el archivo como nueva ruta." };
  return { target, item, elements, reason: "" };
}

export function linkReplacementTarget(draft, elementIds, target) {
  const ids = new Set(elementIds);
  return draft.map((element) => ids.has(element.id) ? { ...element, overwriteTarget: { ...target } } : element);
}

// Called only after UI validation and explicit confirmation. No old state is
// retained here; other originals and independent editor copies remain untouched.
export function replaceLibraryRoute(data, { activeId, target, parsed, updatedAt }) {
  const context = replacementContext(data, activeId);
  if (context.reason) throw new Error(context.reason);
  if (context.target.id !== target.id || context.target.collection !== target.collection || context.target.revision !== target.revision)
    throw new Error("El destino de la sobrescritura ha cambiado. Revisa y vuelve a confirmar.");
  if (target.collection === "segments" && parsed.tracks.length !== 1)
    throw new Error("No se pueden guardar varios tramos en un solo segmento.");
  const contentRevision = target.revision + 1;
  const geometry = target.collection === "routes" ? { tracks: parsed.tracks } : { points: parsed.tracks[0] };
  const { contentStored: _stored, summary: _summary, bounds: _bounds, ...metadata } = context.item;
  return {
    ...data,
    [target.collection]: data[target.collection].map((item) => item.id === target.id ? {
      ...metadata,
      ...geometry,
      original: parsed.original,
      originalBase64: parsed.originalBase64,
      filename: parsed.filename,
      waypoints: parsed.waypoints,
      contentRevision,
      updatedAt,
    } : item),
    draft: linkReplacementTarget(data.draft, context.elements.map((element) => element.id), { ...target, revision: contentRevision }),
  };
}
