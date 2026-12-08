import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

export const migrationSource = readFileSync(new URL("../migrations/007_compact_library.sql", import.meta.url), "utf8");
export const replacementSource = readFileSync(new URL("../migrations/006_route_replacement.sql", import.meta.url), "utf8");
export const selectedOnlySource = readFileSync(new URL("../migrations/008_selected_only.sql", import.meta.url), "utf8");
export const elevationSource = readFileSync(new URL("../migrations/009_elevation_gain.sql", import.meta.url), "utf8");
export function definitions(source) {
  return [...source.matchAll(/CREATE OR REPLACE FUNCTION\s+(\w+)[\s\S]*?AS \$\$([\s\S]*?)\$\$;/g)].map(([,name,body]) => ({name,body}));
}
// SQL statements containing function bodies / quoted literals cannot be split on every semicolon.
export function splitStatements(source) {
  const result = []; let start = 0, quoted = false, dollar = false, comment = false;
  for (let i=0;i<source.length;i++) {
    if (comment) { if (source[i]==="\n") comment=false; continue; }
    if (!quoted && !dollar && source.slice(i,i+2)==="--") { comment=true; i++; continue; }
    if (!quoted && source.slice(i,i+2)==="$$") { dollar=!dollar; i++; continue; }
    if (!dollar && source[i]==="'") { if (quoted && source[i+1]==="'") {i++; continue;} quoted=!quoted; }
    if (!quoted && !dollar && source[i]===";") { result.push(source.slice(start,i+1)); start=i+1; }
  }
  assert.ok(!quoted && !dollar, "Unclosed SQL literal");
  if (source.slice(start).replace(/--[^\n]*/g, "").trim()) result.push(source.slice(start));
  return result;
}
export function effectiveDefinitions() {
  const result = new Map();
  for (const file of ["003_incremental_sync.sql","004_current_only.sql","005_metadata_waypoints.sql","006_route_replacement.sql"]) {
    for (const {name,body} of definitions(readFileSync(new URL(`../migrations/${file}`,import.meta.url),"utf8"))) result.set(name,body);
  }
  result.set("tudagpx_commit_catalog",result.get("tudagpx_save_workspace"));
  for(const {name,body} of definitions(migrationSource)) result.set(name,body);
  for(const {name,body} of definitions(selectedOnlySource)) result.set(name,body);
  for(const {name,body} of definitions(elevationSource)) result.set(name,body);
  return result;
}
export async function verifyDefinitions(sql) {
  const defs=effectiveDefinitions();
  for(const [name,body] of defs) {
    const [row]=await sql`SELECT count(*)::int AS matches FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=${name} AND p.prosrc=${body}`;
    assert.equal(row.matches,1,`Unexpected definition ${name}`);
  }
  return defs.size;
}
export const normalizeWorkspaceSQL = `CREATE OR REPLACE FUNCTION pg_temp.normalized_workspace(doc jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE c text; a jsonb; BEGIN
 FOREACH c IN ARRAY ARRAY['routes','segments'] LOOP
  SELECT coalesce(jsonb_agg(tudagpx_normalize_original(value) ORDER BY ord),'[]') INTO a FROM jsonb_array_elements(doc->c) WITH ORDINALITY t(value,ord);
  doc:=jsonb_set(doc,ARRAY[c],a);
 END LOOP; RETURN doc; END $$`;
export const reconstructSQL = `CREATE OR REPLACE FUNCTION pg_temp.reconstruct_workspace(p_owner text,doc jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE c text; a jsonb; BEGIN
 FOREACH c IN ARRAY ARRAY['routes','segments'] LOOP
  SELECT coalesce(jsonb_agg((value-ARRAY['tracks','points','contentStored','summary','bounds'])||asset.content ORDER BY ord),'[]') INTO a
   FROM jsonb_array_elements(doc->c) WITH ORDINALITY t(value,ord)
   LEFT JOIN tudagpx_library_assets asset ON asset.owner_id=p_owner AND asset.collection=c AND asset.item_id=value->>'id';
  doc:=jsonb_set(doc,ARRAY[c],a);
 END LOOP; RETURN doc; END $$`;
export const transformSQL = `DO $$ DECLARE head record; c text; item jsonb; a jsonb; doc jsonb; BEGIN
 FOR head IN SELECT * FROM tudagpx_workspace_versions LOOP
  doc:=head.payload;
  FOREACH c IN ARRAY ARRAY['routes','segments'] LOOP
   a:='[]';
   FOR item IN SELECT value FROM jsonb_array_elements(doc->c) LOOP
    IF item ?| ARRAY['contentStored','summary','bounds'] THEN RAISE EXCEPTION 'Unexpected existing compact fields'; END IF;
    INSERT INTO tudagpx_library_assets(owner_id,collection,item_id,content_revision,content) VALUES(head.owner_id,c,item->>'id',coalesce((item->>'contentRevision')::bigint,0),tudagpx_asset_content(item));
    a:=a||jsonb_build_array(tudagpx_catalog_item(item,c));
   END LOOP;
   doc:=jsonb_set(doc,ARRAY[c],a);
  END LOOP;
  UPDATE tudagpx_workspace_versions SET payload=doc WHERE owner_id=head.owner_id AND version=head.version;
 END LOOP;
END $$`;
export const aggregateSQL = `SELECT
 (SELECT count(*)::int FROM tudagpx_workspace_versions) AS heads,
 (SELECT coalesce(sum(octet_length(payload::text)),0)::text FROM tudagpx_workspace_versions) AS head_json_bytes,
 (SELECT coalesce(sum(octet_length(content::text)),0)::text FROM tudagpx_library_assets) AS asset_json_bytes,
 (SELECT count(*)::int FROM tudagpx_library_assets) AS assets,
 (SELECT count(*)::int FROM tudagpx_upload_parts) AS staged_parts,
 pg_total_relation_size('tudagpx_workspace_versions')::text AS head_relation_bytes,
 pg_total_relation_size('tudagpx_library_assets')::text AS asset_relation_bytes,
 pg_database_size(current_database())::text AS database_bytes`;
