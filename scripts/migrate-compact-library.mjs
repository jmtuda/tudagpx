import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cloudSQL } from "../server/catalogCloud.js";
import { migrationSource, selectedOnlySource, elevationSource, splitStatements, definitions, replacementSource, verifyDefinitions, normalizeWorkspaceSQL, reconstructSQL, transformSQL, aggregateSQL } from "../server/catalogMigration.js";
import { transactionFixtureSQL } from "../server/catalogFixture.js";

const fingerprintSQL=`SELECT md5(coalesce(string_agg(owner_id||':'||version||':'||md5(payload::text),'|' ORDER BY owner_id),'')) AS heads,
 (SELECT md5(coalesce(string_agg(owner_id||':'||collection||':'||item_id||':'||content_revision||':'||md5(content::text),'|' ORDER BY owner_id,collection,item_id),'')) FROM tudagpx_library_assets) AS assets FROM tudagpx_workspace_versions`;

async function main() {
 assert.ok(process.argv.includes("--confirm-lossless-migration"),"Requires --confirm-lossless-migration");
 const sql=cloudSQL();
 const [installed]=await sql`SELECT to_regclass('public.tudagpx_library_assets') IS NOT NULL AS installed`;
 if(installed.installed) {
  const count=await verifyDefinitions(sql);
  console.log(JSON.stringify({alreadyInstalled:true,effectiveFunctionCount:count,storage:(await sql.query(aggregateSQL))[0]}));
  return;
 }
 // Verify exactly the authoritative 006 function, never reinstall older migrations.
 const expected=definitions(replacementSource).find(x=>x.name==="tudagpx_save_workspace").body;
 const fixture=`compact-verification-${randomUUID()}`;
 const results=await sql.transaction([
  sql.query("SET LOCAL lock_timeout='10s'"),
  sql.query("SET LOCAL statement_timeout='240s'"),
  sql.query("LOCK TABLE tudagpx_workspace_versions,tudagpx_upload_parts IN EXCLUSIVE MODE"),
  sql.query("CREATE TEMP TABLE compact_definition_guard(ok boolean) ON COMMIT DROP"),
  sql`INSERT INTO compact_definition_guard SELECT count(*)=1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='tudagpx_save_workspace' AND p.prosrc=${expected}`,
  sql.query("DO $$ BEGIN IF NOT (SELECT ok FROM compact_definition_guard) THEN RAISE EXCEPTION 'Unexpected save definition; aborted'; END IF; IF EXISTS(SELECT 1 FROM tudagpx_workspace_versions GROUP BY owner_id HAVING count(*)<>1) THEN RAISE EXCEPTION 'Unexpected historical heads'; END IF; END $$"),
  ...splitStatements(migrationSource).map(s=>sql.query(s)),
  ...splitStatements(selectedOnlySource).map(s=>sql.query(s)),
  ...splitStatements(elevationSource).map(s=>sql.query(s)),
  sql.query(`DO $$ BEGIN
   IF tudagpx_elevation_gain('[[{"ele":0},{"ele":1},{"ele":2}]]'::jsonb) <> '{"ascent":0,"descent":0}'::jsonb
    OR tudagpx_elevation_gain('[[{"ele":0},{"ele":3},{"ele":2}]]'::jsonb) <> '{"ascent":3,"descent":0}'::jsonb
   THEN RAISE EXCEPTION 'Elevation derivation guard failed'; END IF;
  END $$`),
  sql.query(normalizeWorkspaceSQL),sql.query(reconstructSQL),
  // The new implementation is exercised against a tiny synthetic owner BEFORE touching real heads.
  sql.query(transactionFixtureSQL(fixture)),
  sql.query(`CREATE TEMP TABLE compact_guard ON COMMIT DROP AS SELECT owner_id,version,
    md5(pg_temp.normalized_workspace(payload)::text) AS hash,octet_length(payload::text) AS bytes,
    jsonb_array_length(payload->'routes') AS routes,jsonb_array_length(payload->'segments') AS segments,jsonb_array_length(payload->'draft') AS drafts
    FROM tudagpx_workspace_versions`),
  sql.query(`CREATE TEMP TABLE compact_parts_guard ON COMMIT DROP AS SELECT md5(coalesce(string_agg(owner_id||':'||upload_id||':'||part||':'||total||':'||created_at::text||':'||md5(chunk),'|' ORDER BY owner_id,upload_id,part),'')) AS hash FROM tudagpx_upload_parts`),
  sql.query(transformSQL),
  sql.query(`DO $$ BEGIN
   IF EXISTS(SELECT 1 FROM compact_guard g FULL JOIN tudagpx_workspace_versions v USING(owner_id,version)
     WHERE g.hash IS DISTINCT FROM md5(pg_temp.reconstruct_workspace(v.owner_id,v.payload)::text)) THEN RAISE EXCEPTION 'Lossless reconstruction hash mismatch; entire migration rolled back'; END IF;
   IF (SELECT hash FROM compact_parts_guard) IS DISTINCT FROM (SELECT md5(coalesce(string_agg(owner_id||':'||upload_id||':'||part||':'||total||':'||created_at::text||':'||md5(chunk),'|' ORDER BY owner_id,upload_id,part),'')) FROM tudagpx_upload_parts) THEN RAISE EXCEPTION 'Staged work changed'; END IF;
   IF (SELECT count(*) FROM tudagpx_library_assets)<>(SELECT coalesce(sum(routes+segments),0) FROM compact_guard) THEN RAISE EXCEPTION 'Asset count mismatch'; END IF;
  END $$`),
  sql.query(`SELECT coalesce(sum(bytes),0)::text AS before_head_json_bytes,sum(routes)::int AS routes,sum(segments)::int AS segments,sum(drafts)::int AS drafts,
    md5(coalesce(string_agg(owner_id||':'||version||':'||hash,'|' ORDER BY owner_id),'')) AS normalized_before_hash FROM compact_guard`),
  sql.query(`SELECT md5(coalesce(string_agg(owner_id||':'||version||':'||md5(pg_temp.reconstruct_workspace(owner_id,payload)::text),'|' ORDER BY owner_id),'')) AS reconstructed_after_hash FROM tudagpx_workspace_versions`),
  sql.query(aggregateSQL),sql.query(fingerprintSQL),
 ]);
 const before=results.at(-4)[0],after=results.at(-3)[0],storage=results.at(-2)[0],committed=results.at(-1)[0];
 assert.equal(before.normalized_before_hash,after.reconstructed_after_hash);
 const effectiveFunctionCount=await verifyDefinitions(sql);
 // Exact committed readback: aggregate head identity + JSON hash + asset identity/hash, never payloads.
 const first=(await sql.query(fingerprintSQL))[0];
 assert.deepEqual(first,committed,"Committed readback differs from transaction fingerprint");
 const second=(await sql.query(fingerprintSQL))[0];
 assert.deepEqual(first,second,"Committed state changed during readback");
 console.log(JSON.stringify({migration:"compact-library-v2",fixturePassedBeforeOwnerTransform:true,losslessHashesVerified:true,before,after,storage,effectiveFunctionCount,readback:first,note:"Logical JSON bytes and allocated relation/database bytes are different metrics. No VACUUM FULL; no owner payload downloaded."},null,2));
}
main().catch(e=>{ console.error("Compact migration failed",e.code||e.name,e.message?.replace(/postgres(?:ql)?:\/\/\S+/g,"[redacted]"));process.exitCode=1; });
