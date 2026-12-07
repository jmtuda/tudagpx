// Upload caps and download bounds are independent. PostgreSQL slices Unicode characters.
export const CATALOG_POLICY = "compact-library-v2";
export const DOWNLOAD_PART_SIZE = 512000;
export const MAX_DOWNLOAD_PARTS = 10000;
export function assetQuery(query = {}) {
  const requested = ["collection", "item", "content", "revision"].some((key) => query[key] !== undefined);
  if (!requested) return null;
  if (!["routes", "segments"].includes(query.collection) || typeof query.item !== "string" || !query.item ||
    !["geometry", "original", "full"].includes(query.content)) throw new Error("Contenido no válido.");
  if (query.metadata !== "1" && (!Number.isSafeInteger(Number(query.revision)) || Number(query.revision) < 0))
    throw new Error("Revisión no válida.");
  return { collection: query.collection, id: query.item, content: query.content };
}
export function validDownloadPart(part) {
  return Number.isSafeInteger(part) && part >= 0 && part < MAX_DOWNLOAD_PARTS;
}
export async function readAsset(sql, ownerId, query, target) {
  const revision = query.metadata === "1" ? null : Number(query.revision);
  const part = query.metadata === "1" ? null : Number(query.part);
  if (part !== null && !validDownloadPart(part)) return { status: 400, body: { error: "Parte no válida." } };
  // Projection, serialization and bounded slicing stay in SQL; even metadata never downloads the asset.
  const [row] = await sql`SELECT content_revision::text AS revision,
    CASE WHEN ${part}::int IS NULL THEN ceil(char_length(projected::text)::numeric / ${DOWNLOAD_PART_SIZE})::int ELSE NULL END AS parts,
    CASE WHEN ${part}::int IS NOT NULL AND content_revision = ${revision}::bigint AND ${part}::bigint * ${DOWNLOAD_PART_SIZE} < char_length(projected::text)
      THEN substring(projected::text FROM ${Math.min(part * DOWNLOAD_PART_SIZE + 1, 1000000000)}::int FOR ${DOWNLOAD_PART_SIZE}::int) ELSE NULL END AS chunk
    FROM (SELECT content_revision, CASE ${target.content}::text
      WHEN 'geometry' THEN content - 'originalBase64'
      WHEN 'original' THEN content - ARRAY['tracks','points'] ELSE content END AS projected
      FROM tudagpx_library_assets WHERE owner_id=${ownerId} AND collection=${target.collection} AND item_id=${target.id}) a`;
  if (!row) return { status: 404, body: { error: "Contenido no encontrado." } };
  if (revision !== null && Number(row.revision) !== revision) return { status: 409, body: { error: "El recorrido ha cambiado. Repite la descarga." } };
  if (part !== null && row.chunk === null) return { status: 404, body: { error: "Parte no encontrada." } };
  return { status: 200, body: part === null ? { parts: row.parts, contentRevision: Number(row.revision), partSize: DOWNLOAD_PART_SIZE } : { chunk: row.chunk } };
}
