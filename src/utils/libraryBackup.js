// Assemble a user-requested backup one record at a time. Avoid one enormous
// JSON.stringify of the whole library (which can exceed the JS string limit).
export async function buildLibraryBackup(data, resolve, onProgress = () => {}) {
  const parts = [];
  const total = data.routes.length + data.segments.length;
  let completed = 0;
  const clean = (item) => {
    const { contentStored: _stored, geometryLoaded: _loaded, summary: _summary, bounds: _bounds, kind, original, ...record } = item;
    if (kind === "segment") delete record.tracks;
    if (!record.originalBase64 && original !== undefined) record.original = original;
    return record;
  };
  parts.push('{"schema":1,"routes":[');
  for (const [collection, separator] of [["routes", '],"segments":['], ["segments", '],"draft":[']]) {
    for (let index = 0; index < data[collection].length; index++) {
      const item = data[collection][index];
      const loaded = await resolve({ ...item, kind: collection === "routes" ? "route" : "segment" }, { full: true });
      // A failure aborts before any incomplete backup is offered for download.
      parts.push(new Blob([`${index ? "," : ""}${JSON.stringify(clean(loaded))}`]));
      onProgress(++completed, total);
    }
    parts.push(separator);
  }
  for (let index = 0; index < data.draft.length; index++)
    parts.push(new Blob([`${index ? "," : ""}${JSON.stringify(data.draft[index])}`]));
  parts.push(`],"draftName":${JSON.stringify(data.draftName)},"projects":[]}`);
  return new Blob(parts, { type: "application/json" });
}
