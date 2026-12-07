import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cloudSQL } from "../server/catalogCloud.js";
import { effectiveDefinitions, splitStatements, verifyDefinitions } from "../server/catalogMigration.js";
const sql = cloudSQL();
const source = readFileSync(new URL("../migrations/008_selected_only.sql", import.meta.url), "utf8");
for (const [name, body] of effectiveDefinitions()) {
  if (name === "tudagpx_catalog_document") continue;
  const [row] = await sql`SELECT count(*)::int AS matches FROM pg_proc WHERE proname=${name} AND prosrc=${body}`;
  assert.equal(row.matches, 1, `Unexpected prior definition: ${name}`);
}
const fingerprint = `SELECT
 (SELECT md5(coalesce(string_agg(owner_id||version||md5(payload::text),'|' ORDER BY owner_id),'')) FROM tudagpx_workspace_versions) AS heads,
 (SELECT md5(coalesce(string_agg(owner_id||collection||item_id||content_revision||md5(content::text),'|' ORDER BY owner_id,collection,item_id),'')) FROM tudagpx_library_assets) AS assets`;
const result = await sql.transaction([
  sql.query("SET LOCAL lock_timeout='10s'"),
  sql.query("LOCK TABLE tudagpx_workspace_versions,tudagpx_library_assets IN SHARE MODE"),
  sql.query(`CREATE TEMP TABLE selected_only_guard ON COMMIT DROP AS ${fingerprint}`),
  ...splitStatements(source).map((text) => sql.query(text)),
  sql.query(`DO $$ DECLARE doc jsonb; BEGIN
   doc:=tudagpx_catalog_document('{"routes":[{"id":"r","tracks":[[{"lat":1,"lon":2}]],"name":"Exact"}],"segments":[{"id":"s","points":[{"lat":1,"lon":2}]}],"draft":[{"id":"open","points":[]}]}'::jsonb);
   IF doc->'routes'->0 ? 'tracks' OR doc->'segments'->0 ? 'points' OR doc->'routes'->0->>'name'<>'Exact' OR doc->'draft' IS DISTINCT FROM '[{"id":"open","points":[]}]'::jsonb THEN RAISE EXCEPTION 'Catalog projection failed'; END IF;
  END $$`),
  sql.query(`DO $$ BEGIN IF (SELECT row_to_json(g)::text FROM selected_only_guard g) IS DISTINCT FROM (SELECT row_to_json(f)::text FROM (${fingerprint}) f) THEN RAISE EXCEPTION 'Workspace/assets changed'; END IF; END $$`),
  sql.query(`SELECT count(*)::int AS heads,sum(jsonb_array_length(payload->'routes'))::int AS routes,sum(jsonb_array_length(payload->'segments'))::int AS segments,sum(octet_length(tudagpx_catalog_document(payload)::text))::text AS catalog_read_bytes FROM tudagpx_workspace_versions`),
]);
console.log(JSON.stringify({ definitionsVerified: await verifyDefinitions(sql), dataUnchanged: true, projectionFixturePassed: true, catalog: result.at(-1)[0], note: "Only read projection changed; no user records rewritten or downloaded." }));
