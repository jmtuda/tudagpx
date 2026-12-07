import {
  createWorkspacePatch,
  emptyCloudWorkspace,
  sameValue,
  CURRENT_POLICY,
} from "./workspacePatch.js";
import { currentWorkspace } from "./currentWorkspace.js";
import { validateWorkspace } from "./workspace.js";
import { compactLibraryWorkspace, normalizeConfirmedLibrary } from "./compactLibrary.js";

export const PART_SIZE = 128_000;
export const MAX_PARTS = 1024;
export const MAX_DOWNLOAD_PARTS = 10000;
export function splitWorkspace(text) {
  const parts = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + PART_SIZE, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    parts.push(text.slice(start, end));
    start = end;
  }
  if (parts.length > MAX_PARTS)
    throw new Error(
      "La biblioteca supera el tamaño admitido. Descarga una copia de seguridad.",
    );
  return parts;
}
export async function readResponse(response) {
  let result;
  try {
    result = await response.json();
  } catch {
    const message =
      response.status === 413
        ? "El servidor ha rechazado el tamaño de la transferencia. Descarga una copia y actualiza la aplicación."
        : response.status === 401
          ? "La sesión ha caducado. Descarga una copia antes de volver a entrar."
          : `El servidor no ha respondido correctamente (HTTP ${response.status}). Conserva la pestaña y reintenta.`;
    throw new Error(message);
  }
  if (!response.ok) {
    const error = new Error(
      result?.error || `Error de servidor (HTTP ${response.status}).`,
    );
    error.status = response.status;
    throw error;
  }
  if (!result || typeof result !== "object")
    throw new Error(
      "Respuesta de servidor incompleta. No se ha confirmado el guardado.",
    );
  return result;
}
async function parallel(items, run) {
  let index = 0;
  const results = [];
  await Promise.all(
    Array.from({ length: Math.min(4, items.length) }, async () => {
      while (index < items.length) {
        const i = index++;
        results[i] = await run(items[i], i);
      }
    }),
  );
  return results;
}
export function createRemoteStore(fetcher = fetch, { cache } = {}) {
  let version = 0;
  let ownerId = null;
  let baseline = emptyCloudWorkspace();
  let pending = null;
  let stagedData = baseline;
  let inFlight = false;
  let blocked = false;
  let cacheQueue = Promise.resolve();
  const geometryCache = new Map();
  const itemRequests = new Map();
  let contentEpoch = 0;
  function invalidateItems(patch) {
    let changed = false;
    for (const collection of ["routes", "segments"]) {
      const ids = new Set([...(patch.remove?.[collection] || []), ...(patch.replace?.[collection] || []).map((entry) => entry.id)]);
      if (ids.size) changed = true;
      for (const key of geometryCache.keys()) if (ids.has(JSON.parse(key)[1]) && JSON.parse(key)[0] === collection) geometryCache.delete(key);
    }
    if (changed) contentEpoch++;
  }
  const snapshot = (value) => JSON.parse(JSON.stringify(value));
  function persist() {
    if (!cache || !ownerId) return Promise.resolve();
    const envelope = snapshot({
      policy: CURRENT_POLICY,
      version,
      data: baseline,
      pending,
      conflicted: blocked,
    });
    cacheQueue = cacheQueue
      .catch(() => {})
      .then(() => cache.save(ownerId, envelope));
    return cacheQueue;
  }
  async function request(query = "", body, method = "GET") {
    return readResponse(
      await fetcher(`/api/workspace${query}`, {
        method,
        credentials: "same-origin",
        cache: "no-store",
        ...(body === undefined
          ? {}
          : {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }),
      }),
    );
  }
  return {
    async loadItem(item, { original = false, full = false } = {}) {
      if (!item.contentStored) return item;
      const collection = item.kind === "segment" || Array.isArray(item.points) ? "segments" : "routes";
      const revision = item.contentRevision ?? 0;
      const key = JSON.stringify([collection, item.id, revision]);
      const needsLegacy = collection === "routes" && (!Array.isArray(item.waypoints) || typeof item.description !== "string");
      const content = full || (!original && needsLegacy) ? "full" : original ? "original" : "geometry";
      const requestKey = `${key}:${content}`;
      let asset;
      if (content === "geometry" && geometryCache.has(key)) {
        asset = geometryCache.get(key);
        geometryCache.delete(key); geometryCache.set(key, asset);
      } else {
        if (!itemRequests.has(requestKey)) {
          const account = ownerId;
          const epoch = contentEpoch;
          const job = (async () => {
            const query = `?collection=${collection}&item=${encodeURIComponent(item.id)}&content=${content}`;
            try {
              const info = await request(`${query}&metadata=1`);
              if (info.contentRevision !== revision) throw Object.assign(new Error("revision"), { status: 409 });
              if (!Number.isSafeInteger(info.parts) || info.parts < 1 || info.parts > MAX_DOWNLOAD_PARTS) throw new Error("Contenido de recorrido incompleto o demasiado grande.");
              const parts = await parallel(Array.from({ length: info.parts }, (_, i) => i), async (part) => {
                const result = await request(`${query}&revision=${revision}&part=${part}`);
                if (typeof result.chunk !== "string" || !result.chunk.length) throw new Error("Descarga de recorrido incompleta.");
                return result.chunk;
              });
              const result = JSON.parse(parts.join(""));
              const geometry = collection === "routes" ? { tracks: result.tracks } : { points: result.points };
              if (content !== "original") {
                const tracks = collection === "routes" ? result.tracks : [result.points];
                validateWorkspace({ ...emptyCloudWorkspace(), [collection]: [{ id: item.id, name: item.name, ...(collection === "routes" ? { tracks } : { points: result.points }) }] });
                if (account === ownerId && epoch === contentEpoch) {
                  geometryCache.set(key, geometry);
                  while (geometryCache.size > 8) geometryCache.delete(geometryCache.keys().next().value);
                }
              }
              if (content === "original" && typeof result.originalBase64 !== "string") throw new Error("El archivo original no está disponible.");
              // Never merge obsolete metadata from an asset into the current catalog.
              return { ...(content !== "original" ? geometry : {}), ...(content !== "geometry" ? { originalBase64: result.originalBase64 } : {}) };
            } catch (error) {
              if ([404, 409].includes(error.status)) {
                const stale = new Error("Este recorrido ha cambiado o se ha borrado en otra pestaña. Actualiza la biblioteca para abrir su revisión actual; tu trabajo sigue conservado.");
                stale.status = error.status; throw stale;
              }
              throw error;
            }
          })();
          itemRequests.set(requestKey, job);
          void job.finally(() => { if (itemRequests.get(requestKey) === job) itemRequests.delete(requestKey); }).catch(() => {});
        }
        asset = await itemRequests.get(requestKey);
      }
      const result = { ...item, ...snapshot(asset), ...(content !== "original" ? { geometryLoaded: true } : {}) };
      if (collection === "segments" && item.kind === "segment") result.tracks = [result.points];
      return result;
    },
    async load(attempt = 0) {
      const info = await request("?metadata=1");
      if (
        !Number.isSafeInteger(info.version) ||
        !Number.isInteger(info.parts) ||
        info.version < 0 ||
        !Number.isSafeInteger(info.parts) ||
        info.parts < 0
      )
        throw new Error("Metadatos de biblioteca no válidos.");
      if (info.policy !== CURRENT_POLICY)
        throw new Error(
          "El servidor debe actualizarse a la política de estado actual antes de sincronizar.",
        );
      const nextOwner = typeof info.ownerId === "string" ? info.ownerId : null;
      if (nextOwner !== ownerId) { geometryCache.clear(); itemRequests.clear(); }
      ownerId = nextOwner;
      const cached = cache && ownerId ? await cache.load(ownerId) : null;
      if (cached?.pending) {
        // Never discard unsynced work or rebase it silently onto another device.
        if (!Number.isSafeInteger(cached.version) || cached.version < 0)
          throw new Error("Caché pendiente inválida. El trabajo recuperable no se ha borrado.");
        validateWorkspace(cached.data);
        validateWorkspace(cached.pending);
        baseline = cached.policy === CURRENT_POLICY
          ? compactLibraryWorkspace(currentWorkspace(cached.data), { confirmed: true })
          : currentWorkspace(cached.data) || emptyCloudWorkspace();
        version = cached.version;
        pending = currentWorkspace(cached.pending);
        stagedData = pending;
        blocked =
          version !== info.version ||
          cached.policy !== CURRENT_POLICY ||
          cached.conflicted === true;
        return snapshot(pending);
      }
      let data = null;
      if (
        cached?.version === info.version &&
        [CURRENT_POLICY, "current-only-v1"].includes(cached.policy) &&
        cached.data
      ) {
        validateWorkspace(cached.data);
        data = compactLibraryWorkspace(cached.data, { confirmed: true });
      } else if (info.parts) {
        if (info.parts > MAX_DOWNLOAD_PARTS) throw new Error("El catálogo supera el límite de descarga. No se ha borrado ningún dato.");
        let parts;
        try {
          parts = await parallel(
            Array.from({ length: info.parts }, (_, i) => i),
            async (part) => {
              const result = await request(
                `?version=${info.version}&part=${part}`,
              );
              if (typeof result.chunk !== "string" || !result.chunk.length)
                throw new Error(
                  "Descarga incompleta. No se ha sobrescrito ningún dato.",
                );
              return result.chunk;
            },
          );
        } catch (error) {
          // A simultaneous save can replace the only retained revision mid-read.
          if ([404, 409].includes(error.status) && attempt < 2)
            return this.load(attempt + 1);
          throw error;
        }
        data = JSON.parse(parts.join(""));
      }
      if (data) validateWorkspace(data);
      version = info.version;
      baseline = snapshot(data ? compactLibraryWorkspace(data, { confirmed: true }) : emptyCloudWorkspace());
      stagedData = baseline;
      pending = null;
      blocked = false;
      await persist();
      return snapshot(baseline);
    },
    async stage(data) {
      stagedData = snapshot(blocked ? data : normalizeConfirmedLibrary(data, baseline));
      pending =
        !inFlight && sameValue(stagedData, baseline) ? null : stagedData;
      await persist();
    },
    async save(data, { staged = false } = {}) {
      if (!staged) await this.stage(data);
      if (blocked)
        throw new Error(
          "Hay cambios en otra pestaña o dispositivo. Tu trabajo local está conservado: descarga una copia antes de resolver el conflicto.",
        );
      const savedData = snapshot(normalizeConfirmedLibrary(data, baseline));
      const patch = createWorkspacePatch(baseline, savedData);
      if (inFlight) throw new Error("Hay una sincronización en curso.");
      if (!patch) {
        pending = sameValue(stagedData, baseline) ? null : stagedData;
        await persist();
        return snapshot(baseline);
      }
      inFlight = true;
      try {
        const text = JSON.stringify(patch);
        const parts = splitWorkspace(text);
        let body;
        if (parts.length === 1)
          body = { version, patch, policy: CURRENT_POLICY };
        else {
          const upload = crypto.randomUUID();
          await parallel(parts, (chunk, part) =>
            request(
              "",
              {
                upload,
                part,
                total: parts.length,
                chunk,
                policy: CURRENT_POLICY,
              },
              "POST",
            ),
          );
          body = {
            version,
            upload,
            total: parts.length,
            protocol: 2,
            policy: CURRENT_POLICY,
          };
        }
        let result;
        try {
          result = await request("", body, "PUT");
        } catch (error) {
          if (error.status === 409) blocked = true;
          throw error;
        }
        if (
          !Number.isSafeInteger(result.version) ||
          result.version !== version + 1
        )
          throw new Error("El servidor no ha confirmado la versión guardada.");
        version = result.version;
        for (const collection of ["routes", "segments"]) {
          const replacements = new Set((patch.replace?.[collection] || []).map((entry) => entry.id));
          for (const item of savedData[collection]) if (replacements.has(item.id)) {
            delete item.summary; delete item.bounds;
          }
        }
        baseline = compactLibraryWorkspace(savedData, { confirmed: true });
        stagedData = normalizeConfirmedLibrary(stagedData, baseline);
        pending = sameValue(stagedData, baseline) ? null : stagedData;
        invalidateItems(patch);
        await persist();
        return snapshot(baseline);
      } finally {
        inFlight = false;
      }
    },
  };
}
