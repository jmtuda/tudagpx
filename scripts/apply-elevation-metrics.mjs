import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { cloudSQL } from "../server/catalogCloud.js";
import { definitions, effectiveDefinitions, migrationSource, elevationSource, splitStatements, verifyDefinitions } from "../server/catalogMigration.js";
import { elevationGain } from "../src/utils/elevationGain.js";

// Only the explicitly permitted derived fields are masked. All other head columns,
// payload fields, item ordering, summary fields and asset columns remain guarded.
export const maskSQL = `CREATE OR REPLACE FUNCTION pg_temp.elevation_mask(doc jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE c text; a jsonb; BEGIN
 FOREACH c IN ARRAY ARRAY['routes','segments'] LOOP
  SELECT coalesce(jsonb_agg(jsonb_set(value,'{summary}',(value->'summary')-ARRAY['ascent','descent','elevationMethod']) ORDER BY ord),'[]'::jsonb)
   INTO a FROM jsonb_array_elements(doc->c) WITH ORDINALITY t(value,ord);
  doc:=jsonb_set(doc,ARRAY[c],a);
 END LOOP; RETURN doc; END $$`;
// Hash each complete row first; never assemble a library-sized JSON string.
export const fingerprintSQL = `SELECT
 (SELECT md5(coalesce(string_agg(md5(to_jsonb(v)::text),'|' ORDER BY owner_id,version),'')) FROM tudagpx_workspace_versions v) AS heads,
 (SELECT md5(coalesce(string_agg(md5(to_jsonb(a)::text),'|' ORDER BY owner_id,collection,item_id),'')) FROM tudagpx_library_assets a) AS assets,
 (SELECT md5(coalesce(string_agg(md5(to_jsonb(u)::text),'|' ORDER BY owner_id,upload_id,part),'')) FROM tudagpx_upload_parts u) AS staging,
 (SELECT count(*)::int FROM tudagpx_workspace_versions) AS head_count,
 (SELECT count(*)::int FROM tudagpx_library_assets) AS asset_count,
 (SELECT coalesce(jsonb_agg(version ORDER BY owner_id),'[]') FROM tudagpx_workspace_versions) AS versions`;
export const preservedSQL = `SELECT md5(coalesce(string_agg(md5(((to_jsonb(v)-ARRAY['version','payload'])||jsonb_build_object('payload',pg_temp.elevation_mask(payload)))::text),'|' ORDER BY owner_id),'')) AS heads FROM tudagpx_workspace_versions v`;
export const integritySQL = `DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM tudagpx_workspace_versions GROUP BY owner_id HAVING count(*)<>1) THEN RAISE EXCEPTION 'Multiple historical heads; aborted'; END IF;
 IF EXISTS(SELECT 1 FROM tudagpx_workspace_versions WHERE jsonb_typeof(payload->'routes') IS DISTINCT FROM 'array' OR jsonb_typeof(payload->'segments') IS DISTINCT FROM 'array') THEN RAISE EXCEPTION 'Unexpected head shape'; END IF;
 IF EXISTS(SELECT 1 FROM tudagpx_workspace_versions v CROSS JOIN (VALUES('routes'),('segments')) c(category)
  CROSS JOIN LATERAL jsonb_array_elements(v.payload->category) t(item)
  LEFT JOIN tudagpx_library_assets a ON a.owner_id=v.owner_id AND a.collection=category AND a.item_id=item->>'id'
  WHERE a.item_id IS NULL OR a.content_revision IS DISTINCT FROM coalesce((item->>'contentRevision')::bigint,0)
   OR jsonb_typeof(item->'summary') IS DISTINCT FROM 'object' OR item->'contentStored' IS DISTINCT FROM 'true'::jsonb
   OR jsonb_typeof(a.content->CASE WHEN category='routes' THEN 'tracks' ELSE 'points' END) IS DISTINCT FROM 'array')
 THEN RAISE EXCEPTION 'Missing assets, invalid shape or revision mismatch'; END IF;
 IF EXISTS(SELECT 1 FROM tudagpx_library_assets a WHERE NOT EXISTS(SELECT 1 FROM tudagpx_workspace_versions v CROSS JOIN LATERAL jsonb_array_elements(v.payload->a.collection) t(item) WHERE v.owner_id=a.owner_id AND item->>'id'=a.item_id))
 THEN RAISE EXCEPTION 'Orphan assets; aborted'; END IF;
 IF (SELECT count(*) FROM tudagpx_library_assets)<>(SELECT coalesce(sum(jsonb_array_length(payload->'routes')+jsonb_array_length(payload->'segments')),0) FROM tudagpx_workspace_versions) THEN RAISE EXCEPTION 'Duplicate catalog identities'; END IF;
END $$`;
export const recalculateSQL = `DO $$ DECLARE head record; c text; a jsonb; doc jsonb; BEGIN
 FOR head IN SELECT * FROM tudagpx_workspace_versions ORDER BY owner_id FOR UPDATE LOOP
  doc:=head.payload;
  FOREACH c IN ARRAY ARRAY['routes','segments'] LOOP
   SELECT coalesce(jsonb_agg(jsonb_set(item,'{summary}',(item->'summary')||jsonb_build_object(
    'ascent',floor((gain->>'ascent')::double precision+0.5),'descent',floor((gain->>'descent')::double precision+0.5),'elevationMethod','hysteresis-3m-v1')) ORDER BY ord),'[]'::jsonb)
   INTO a FROM jsonb_array_elements(doc->c) WITH ORDINALITY t(item,ord)
   JOIN tudagpx_library_assets asset ON asset.owner_id=head.owner_id AND asset.collection=c AND asset.item_id=item->>'id'
   CROSS JOIN LATERAL (SELECT tudagpx_elevation_gain(CASE WHEN c='routes' THEN asset.content->'tracks' ELSE jsonb_build_array(asset.content->'points') END) AS gain) g;
   doc:=jsonb_set(doc,ARRAY[c],a);
  END LOOP;
  IF doc IS DISTINCT FROM head.payload THEN
   IF head.version>=9007199254740991 OR head.version<0 THEN RAISE EXCEPTION 'Unsafe global version'; END IF;
   UPDATE tudagpx_workspace_versions SET payload=doc,version=head.version+1 WHERE owner_id=head.owner_id AND version=head.version;
  END IF;
 END LOOP;
END $$`;
const totalsSQL = `SELECT c.category,count(*)::int AS items,coalesce(sum((item->'summary'->>'ascent')::double precision),0) AS ascent,
 coalesce(sum((item->'summary'->>'descent')::double precision),0) AS descent
 FROM tudagpx_workspace_versions v CROSS JOIN (VALUES('routes'),('segments')) c(category)
 CROSS JOIN LATERAL jsonb_array_elements(v.payload->category) t(item) GROUP BY category ORDER BY category`;
export async function applyElevationMetrics(sql) {
 const previous=effectiveDefinitions(); previous.delete('tudagpx_elevation_gain');
 previous.set('tudagpx_catalog_item',definitions(migrationSource).find(x=>x.name==='tudagpx_catalog_item').body);
 assert.equal(previous.size,14);
 const fixture=[[0,0.1,0.2,3.5,2.4,0.5,1.1,4.2].map(ele=>({ele}))];
 const expected=elevationGain(fixture);
 const result=await sql.transaction([
  sql.query("SET LOCAL lock_timeout='10s'"),sql.query("SET LOCAL statement_timeout='240s'"),
  sql.query("CREATE TEMP TABLE elevation_definition_guard(name text,body text) ON COMMIT DROP"),
  ...[...previous].map(([name,body])=>sql`INSERT INTO elevation_definition_guard VALUES(${name},${body})`),
  sql.query(`DO $$ BEGIN
   IF EXISTS(SELECT 1 FROM elevation_definition_guard g WHERE (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=g.name AND p.prosrc=g.body)<>1)
    OR to_regprocedure('tudagpx_elevation_gain(jsonb,double precision)') IS NOT NULL THEN RAISE EXCEPTION 'Unexpected prior SQL definitions; aborted'; END IF;
  END $$`),
  // Match the normal writer: owner advisory lock FIRST, then head/table writes.
  sql.query("CREATE TEMP TABLE elevation_owners ON COMMIT DROP AS SELECT DISTINCT owner_id FROM tudagpx_workspace_versions"),
  sql.query("DO $$ DECLARE o record; BEGIN FOR o IN SELECT owner_id FROM elevation_owners ORDER BY owner_id LOOP PERFORM pg_advisory_xact_lock(hashtextextended(o.owner_id,0)); END LOOP; END $$"),
  sql.query("LOCK TABLE tudagpx_workspace_versions,tudagpx_library_assets,tudagpx_upload_parts IN SHARE ROW EXCLUSIVE MODE"),
  sql.query("DO $$ BEGIN IF EXISTS((SELECT owner_id FROM tudagpx_workspace_versions EXCEPT SELECT owner_id FROM elevation_owners) UNION ALL (SELECT owner_id FROM elevation_owners EXCEPT SELECT owner_id FROM tudagpx_workspace_versions)) THEN RAISE EXCEPTION 'Owner set changed while locking'; END IF; END $$"),
  sql.query(integritySQL),sql.query(maskSQL),
  sql.query(`CREATE TEMP TABLE elevation_before ON COMMIT DROP AS ${fingerprintSQL}`),
  sql.query(`CREATE TEMP TABLE elevation_preserved ON COMMIT DROP AS ${preservedSQL}`),
  sql.query("CREATE TEMP TABLE elevation_versions ON COMMIT DROP AS SELECT owner_id,version,md5(payload::text) AS hash FROM tudagpx_workspace_versions"),
  sql.query(`CREATE TEMP TABLE elevation_totals ON COMMIT DROP AS ${totalsSQL}`),
  sql.query("CREATE TEMP TABLE elevation_route_before ON COMMIT DROP AS SELECT owner_id,item->>'id' AS id,(item->'summary'->>'ascent')::double precision AS ascent FROM tudagpx_workspace_versions CROSS JOIN LATERAL jsonb_array_elements(payload->'routes') t(item)"),
  ...splitStatements(elevationSource).map(s=>sql.query(s)),
  sql.query("CREATE TEMP TABLE elevation_preflight(tracks jsonb,expected jsonb) ON COMMIT DROP"),
  sql`INSERT INTO elevation_preflight VALUES(${JSON.stringify(fixture)}::jsonb,${JSON.stringify(expected)}::jsonb)`,
  sql.query("DO $$ BEGIN IF EXISTS(SELECT 1 FROM elevation_preflight WHERE tudagpx_elevation_gain(tracks) IS DISTINCT FROM expected) THEN RAISE EXCEPTION 'JS/SQL preflight mismatch'; END IF; END $$"),
  sql.query(recalculateSQL),sql.query(integritySQL),
  sql.query(`DO $$ BEGIN
   IF (SELECT heads FROM elevation_preserved) IS DISTINCT FROM (SELECT heads FROM (${preservedSQL}) p) THEN RAISE EXCEPTION 'Non-summary head mutation'; END IF;
   IF (SELECT assets FROM elevation_before) IS DISTINCT FROM (SELECT assets FROM (${fingerprintSQL}) p) OR (SELECT staging FROM elevation_before) IS DISTINCT FROM (SELECT staging FROM (${fingerprintSQL}) p) THEN RAISE EXCEPTION 'Assets/staging changed'; END IF;
   IF EXISTS(SELECT 1 FROM elevation_versions b FULL JOIN tudagpx_workspace_versions v USING(owner_id) WHERE b.owner_id IS NULL OR v.owner_id IS NULL OR v.version<>b.version+CASE WHEN b.hash=md5(v.payload::text) THEN 0 ELSE 1 END) THEN RAISE EXCEPTION 'Wrong version increment'; END IF;
  END $$`),
  sql.query(`SELECT (SELECT versions FROM elevation_before) AS before_versions,
   (SELECT jsonb_agg(t ORDER BY category) FROM elevation_totals t) AS before,
   (SELECT jsonb_agg(t ORDER BY category) FROM (${totalsSQL}) t) AS after,
   (SELECT count(*)::int FROM elevation_versions b JOIN tudagpx_workspace_versions v USING(owner_id) WHERE b.version<>v.version) AS changed_heads,
   (SELECT heads FROM elevation_preserved) AS preserved_hash,
   (SELECT min(ratio) FROM (SELECT (item->'summary'->>'ascent')::double precision/nullif(b.ascent,0) AS ratio FROM tudagpx_workspace_versions v CROSS JOIN LATERAL jsonb_array_elements(v.payload->'routes') t(item) JOIN elevation_route_before b ON b.owner_id=v.owner_id AND b.id=item->>'id') r) AS route_min_ratio,
   (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY (item->'summary'->>'ascent')::double precision/nullif(b.ascent,0)) FROM tudagpx_workspace_versions v CROSS JOIN LATERAL jsonb_array_elements(v.payload->'routes') t(item) JOIN elevation_route_before b ON b.owner_id=v.owner_id AND b.id=item->>'id') AS route_median_ratio,
   (SELECT max((item->'summary'->>'ascent')::double precision/nullif(b.ascent,0)) FROM tudagpx_workspace_versions v CROSS JOIN LATERAL jsonb_array_elements(v.payload->'routes') t(item) JOIN elevation_route_before b ON b.owner_id=v.owner_id AND b.id=item->>'id') AS route_max_ratio`),
  sql.query(fingerprintSQL),
 ]);
 const committed=result.at(-1)[0], report=result.at(-2)[0];
 const readback=(await sql.query(fingerprintSQL))[0]; assert.deepEqual(readback,committed,'Committed target changed during readback');
 return {method:'hysteresis-3m-v1',definitionsVerified:await verifyDefinitions(sql),...report,readback,assetsAndStagingUnchanged:true,nonSummaryFieldsUnchanged:true,exactCommittedReadback:true};
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
 assert.ok(process.argv.includes('--confirm-derived-metrics'),'Requires --confirm-derived-metrics');
 applyElevationMetrics(cloudSQL()).then(report=>console.log(JSON.stringify(report,null,2))).catch(e=>{console.error('Elevation migration failed',e.code||e.name,e.message?.replace(/postgres(?:ql)?:\/\/\S+/g,'[redacted]'));process.exitCode=1;});
}
