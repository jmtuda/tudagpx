import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cloudSQL } from "../server/catalogCloud.js";
import { definitions, effectiveDefinitions, migrationSource, elevationSource, splitStatements, verifyDefinitions } from "../server/catalogMigration.js";
import { elevationGain, ELEVATION_METHOD } from "../src/utils/elevationGain.js";
import { fingerprintSQL, maskSQL, preservedSQL, recalculateSQL, integritySQL } from "./apply-elevation-metrics.mjs";

// Synthetic inputs only. No owner geometry or GPX is ever returned to this process.
const track=values=>values.map((ele,i)=>({lat:40+i/10000,lon:-3-i/20000,...(ele===undefined?{}:{ele})}));
const vectors=[
 [],[[]],[track([100,101,99.5,101,100])],
 [track(Array.from({length:51},(_,i)=>i/10))],
 [track([0,2,4,3,6,5,8,7,10])],
 [track([10,8,6,7,4,5,2,3,0])],
 [track([0,5,2,7,4])],[track([0,3])],[track([3,0])],
 [track([0,4,2])],[track([4,0,2])],[track([null,null,undefined])],
 [track([0,5,null,100,102])],[track([0,5,undefined,100,104])],
 [track([0,4]),track([100,96])],[track([0,2]),track([100,102])],
 [track([0,3.499999999999,0.499999999999])],
 [track([0,3.5,0.5,4.000000000001])],
];
let seed=41721;
const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
for(let v=0;v<100;v++) {
 const tracks=[];
 for(let t=0;t<1+v%3;t++) {let ele=100*random();const values=[];for(let i=0;i<80;i++){ele+=(random()-0.5)*8;values.push(random()<0.04?null:ele);}tracks.push(track(values));}
 vectors.push(tracks);
}
const cases=[];
let symmetric=0,asymmetric=0;
for(const tracks of vectors) {
 const reverse=tracks.slice().reverse().map(t=>t.slice().reverse());
 const forward=elevationGain(tracks),back=elevationGain(reverse);
 if(Math.abs(forward.ascent-back.descent)<1e-9&&Math.abs(forward.descent-back.ascent)<1e-9)symmetric++;else asymmetric++;
 for(const threshold of [3,0.5,7])for(const input of [tracks,reverse])cases.push({tracks:input,threshold,expected:elevationGain(input,threshold)});
}
assert.deepEqual(elevationGain(vectors[2]),{ascent:0,descent:0});
assert.deepEqual(elevationGain(vectors[3]),{ascent:5,descent:0});
const literal=x=>`'${JSON.stringify(x).replaceAll("'","''")}'::jsonb`;
async function main() {
 const sql=cloudSQL(),preflight=process.argv.includes('--preflight'),owner=`elevation-verification-${randomUUID()}`;
 const oldStatement=splitStatements(migrationSource).find(s=>s.includes('CREATE OR REPLACE FUNCTION tudagpx_catalog_item('));
 const oldBody=definitions(migrationSource).find(d=>d.name==='tudagpx_catalog_item').body;
 const previous=effectiveDefinitions();previous.delete('tudagpx_elevation_gain');previous.set('tudagpx_catalog_item',oldBody);
 if(!preflight)assert.equal(await verifyDefinitions(sql),15);
 const fixtureTracks=[track([0,1,2,4,3,7,4,5]),track([100,104,null,20,19,17])];
 const replacementTracks=[track([0,1,2,5,4,8,5])];
 const fixture={schema:1,routes:[{id:'r',name:'Synthetic',tracks:fixtureTracks,originalBase64:Buffer.from('<gpx>synthetic untouched bytes ñ</gpx>\r\n').toString('base64')}],segments:[{id:'s',name:'Synthetic segment',points:fixtureTracks[0]}],draft:[],draftName:'Synthetic draft',projects:[]};
 const expected=elevationGain(fixtureTracks),replacementExpected=elevationGain(replacementTracks);
 const statements=[
  sql.query("SET LOCAL lock_timeout='10s'"),sql.query("SET LOCAL statement_timeout='120s'"),
  sql`SELECT pg_advisory_xact_lock(hashtextextended(${owner},0))`,
  sql.query("LOCK TABLE tudagpx_workspace_versions,tudagpx_library_assets,tudagpx_upload_parts IN SHARE ROW EXCLUSIVE MODE"),
  sql.query(`CREATE TEMP TABLE elevation_test_guard ON COMMIT DROP AS ${fingerprintSQL}`),
 ];
 if(preflight){
  statements.push(sql.query("CREATE TEMP TABLE elevation_test_defs(name text,body text) ON COMMIT DROP"));
  for(const [name,body] of previous)statements.push(sql`INSERT INTO elevation_test_defs VALUES(${name},${body})`);
  statements.push(sql.query("DO $$ BEGIN IF EXISTS(SELECT 1 FROM elevation_test_defs g WHERE (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=g.name AND p.prosrc=g.body)<>1) OR to_regprocedure('tudagpx_elevation_gain(jsonb,double precision)') IS NOT NULL THEN RAISE EXCEPTION 'Unexpected preflight definitions'; END IF; END $$"));
  statements.push(...splitStatements(elevationSource).map(s=>sql.query(s)));
 }
 statements.push(
  sql.query(oldStatement.replace('FUNCTION tudagpx_catalog_item(','FUNCTION pg_temp.elevation_old_catalog_item(')),
  sql.query('CREATE TEMP TABLE elevation_vectors ON COMMIT DROP AS SELECT value AS fixture FROM jsonb_array_elements(\'[]\'::jsonb)'),
  sql`INSERT INTO elevation_vectors SELECT value FROM jsonb_array_elements(${JSON.stringify(cases)}::jsonb)`,
  sql.query(`DO $$ DECLARE f jsonb; actual jsonb; expected jsonb; old jsonb; new jsonb; item jsonb; threshold double precision; BEGIN
   FOR f IN SELECT fixture FROM elevation_vectors LOOP
    threshold:=(f->>'threshold')::double precision;
    actual:=tudagpx_elevation_gain(f->'tracks',threshold); expected:=f->'expected';
    IF abs((actual->>'ascent')::double precision-(expected->>'ascent')::double precision)>1e-9 OR abs((actual->>'descent')::double precision-(expected->>'descent')::double precision)>1e-9 THEN RAISE EXCEPTION 'Unrounded JS/SQL mismatch'; END IF;
    IF threshold=3 THEN
     item:=jsonb_build_object('id','fixture','name','fixture','tracks',f->'tracks','originalBase64','ZXhhY3Q=');
     old:=pg_temp.elevation_old_catalog_item(item,'routes'); new:=tudagpx_catalog_item(item,'routes');
     IF (old-'summary') IS DISTINCT FROM (new-'summary') OR ((old->'summary')-ARRAY['ascent','descent']) IS DISTINCT FROM ((new->'summary')-ARRAY['ascent','descent','elevationMethod']) THEN RAISE EXCEPTION 'Distance/bounds/previews/metadata changed'; END IF;
     IF new->'summary'->>'elevationMethod'<>'hysteresis-3m-v1' OR (new->'summary'->>'ascent')::double precision<>floor((expected->>'ascent')::double precision+0.5) OR (new->'summary'->>'descent')::double precision<>floor((expected->>'descent')::double precision+0.5) THEN RAISE EXCEPTION 'Rounded catalog mismatch'; END IF;
    END IF;
   END LOOP;
   BEGIN PERFORM tudagpx_elevation_gain('[]',0); RAISE EXCEPTION 'Invalid threshold accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
   BEGIN PERFORM tudagpx_elevation_gain('[]','NaN'::double precision); RAISE EXCEPTION 'NaN threshold accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  END $$`),
  sql.query(`DO $$ DECLARE v bigint; doc jsonb; hash text; BEGIN
   SELECT version INTO v FROM tudagpx_save_workspace('${owner}',0,${literal(fixture)},false);
   IF v<>1 THEN RAISE EXCEPTION 'First save version'; END IF;
   SELECT payload INTO doc FROM tudagpx_workspace_versions WHERE owner_id='${owner}';
   IF doc->'routes'->0->'summary'->>'elevationMethod'<>'${ELEVATION_METHOD}' OR (doc->'routes'->0->'summary'->>'ascent')::double precision<>${Math.round(expected.ascent)} OR (doc->'routes'->0->'summary'->>'descent')::double precision<>${Math.round(expected.descent)} THEN RAISE EXCEPTION 'New route metrics'; END IF;
   IF doc->'segments'->0->'summary'->>'elevationMethod'<>'${ELEVATION_METHOD}' THEN RAISE EXCEPTION 'Segment method'; END IF;
   IF tudagpx_catalog_document(doc)->'routes'->0 ? 'tracks' OR tudagpx_catalog_document(doc)->'segments'->0 ? 'points' THEN RAISE EXCEPTION 'Selected-only projection regressed'; END IF;
   SELECT md5(string_agg(to_jsonb(a)::text,'|' ORDER BY collection,item_id)) INTO hash FROM tudagpx_library_assets a WHERE owner_id='${owner}';
   SELECT version INTO v FROM tudagpx_save_workspace('${owner}',1,'{"routes":[{"id":"r","fields":{"description":"Metadata only"}}]}'::jsonb,true);
   IF v<>2 OR hash IS DISTINCT FROM (SELECT md5(string_agg(to_jsonb(a)::text,'|' ORDER BY collection,item_id)) FROM tudagpx_library_assets a WHERE owner_id='${owner}') THEN RAISE EXCEPTION 'Metadata changed assets'; END IF;
   SELECT version INTO v FROM tudagpx_save_workspace('${owner}',2,${literal({replace:{routes:[{id:'r',revision:0}]},routes:[{id:'r',fields:{contentRevision:1,tracks:replacementTracks,originalBase64:fixture.routes[0].originalBase64}}]})},true);
   IF v<>3 THEN RAISE EXCEPTION 'Overwrite version'; END IF;
   SELECT payload INTO doc FROM tudagpx_workspace_versions WHERE owner_id='${owner}';
   IF doc->'routes'->0->'summary'->>'elevationMethod'<>'${ELEVATION_METHOD}' OR (doc->'routes'->0->'summary'->>'ascent')::double precision<>${Math.round(replacementExpected.ascent)} OR (doc->'routes'->0->'summary'->>'descent')::double precision<>${Math.round(replacementExpected.descent)} THEN RAISE EXCEPTION 'Overwrite metrics'; END IF;
   IF (SELECT count(*) FROM tudagpx_workspace_versions WHERE owner_id='${owner}')<>1 OR (SELECT count(*) FROM tudagpx_library_assets WHERE owner_id='${owner}')<>2 THEN RAISE EXCEPTION 'Hidden history or assets'; END IF;
   IF (SELECT content->>'originalBase64' FROM tudagpx_library_assets WHERE owner_id='${owner}' AND collection='routes' AND item_id='r')<>'${fixture.routes[0].originalBase64}' THEN RAISE EXCEPTION 'Original bytes changed'; END IF;
  END $$`),
  sql.query(maskSQL),
  sql.query(preservedSQL),
  sql.query(`UPDATE tudagpx_workspace_versions SET payload=jsonb_set(payload,'{routes,0,summary}',(payload->'routes'->0->'summary')||'{"ascent":99999,"descent":99999,"elevationMethod":"legacy","km":123.456,"extraPreserved":{"sentinel":true}}'::jsonb) WHERE owner_id='${owner}'`),
  sql.query(`CREATE TEMP TABLE elevation_recalc_guard ON COMMIT DROP AS SELECT pg_temp.elevation_mask(payload) AS masked,
   (SELECT md5(string_agg(to_jsonb(a)::text,'|' ORDER BY collection,item_id)) FROM tudagpx_library_assets a WHERE owner_id='${owner}') AS assets
   FROM tudagpx_workspace_versions WHERE owner_id='${owner}'`),
  sql.query(recalculateSQL.replace('DO $$ DECLARE',()=> 'CREATE OR REPLACE FUNCTION pg_temp.elevation_recalculate() RETURNS void LANGUAGE plpgsql AS $$ DECLARE').replace('FROM tudagpx_workspace_versions ORDER BY owner_id FOR UPDATE',`FROM tudagpx_workspace_versions WHERE owner_id='${owner}' ORDER BY owner_id FOR UPDATE`)),
  sql.query(integritySQL.replace('DO $$ BEGIN',()=> 'CREATE OR REPLACE FUNCTION pg_temp.elevation_integrity() RETURNS void LANGUAGE plpgsql AS $$ BEGIN')),
  sql.query('SELECT pg_temp.elevation_recalculate()'),sql.query('SELECT pg_temp.elevation_recalculate()'),
  sql.query(integritySQL),
  sql.query(`DO $$ DECLARE doc jsonb; v bigint; BEGIN
   SELECT version,payload INTO v,doc FROM tudagpx_workspace_versions WHERE owner_id='${owner}';
   IF v<>4 OR pg_temp.elevation_mask(doc) IS DISTINCT FROM (SELECT masked FROM elevation_recalc_guard) THEN RAISE EXCEPTION 'Derived-only migration fields/version'; END IF;
   IF (doc->'routes'->0->'summary'->>'ascent')::double precision<>${Math.round(replacementExpected.ascent)} OR doc->'routes'->0->'summary'->>'elevationMethod'<>'hysteresis-3m-v1' THEN RAISE EXCEPTION 'Recalculation from canonical assets failed'; END IF;
   IF (SELECT assets FROM elevation_recalc_guard) IS DISTINCT FROM (SELECT md5(string_agg(to_jsonb(a)::text,'|' ORDER BY collection,item_id)) FROM tudagpx_library_assets a WHERE owner_id='${owner}') THEN RAISE EXCEPTION 'Recalculation changed canonical assets'; END IF;
   BEGIN
    UPDATE tudagpx_workspace_versions SET version=9007199254740991,payload=jsonb_set(payload,'{routes,0,summary,elevationMethod}','"legacy"'::jsonb) WHERE owner_id='${owner}';
    PERFORM pg_temp.elevation_recalculate(); RAISE EXCEPTION 'Unsafe version accepted';
   EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Unsafe global version' THEN RAISE; END IF; END;
   BEGIN
    DELETE FROM tudagpx_library_assets WHERE owner_id='${owner}' AND collection='routes' AND item_id='r';
    PERFORM pg_temp.elevation_integrity(); RAISE EXCEPTION 'Missing asset accepted';
   EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Missing assets, invalid shape or revision mismatch' THEN RAISE; END IF; END;
   BEGIN
    UPDATE tudagpx_library_assets SET content_revision=99 WHERE owner_id='${owner}' AND collection='routes' AND item_id='r';
    PERFORM pg_temp.elevation_integrity(); RAISE EXCEPTION 'Revision mismatch accepted';
   EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Missing assets, invalid shape or revision mismatch' THEN RAISE; END IF; END;
   BEGIN
    INSERT INTO tudagpx_workspace_versions(owner_id,version,payload) SELECT owner_id,version+10,payload FROM tudagpx_workspace_versions WHERE owner_id='${owner}';
    PERFORM pg_temp.elevation_integrity(); RAISE EXCEPTION 'Historical head accepted';
   EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Multiple historical heads; aborted' THEN RAISE; END IF; END;
   IF (SELECT version FROM tudagpx_workspace_versions WHERE owner_id='${owner}')<>4 THEN RAISE EXCEPTION 'Guard rollback did not preserve version'; END IF;
   DELETE FROM tudagpx_library_assets WHERE owner_id='${owner}'; DELETE FROM tudagpx_workspace_versions WHERE owner_id='${owner}'; DELETE FROM tudagpx_upload_parts WHERE owner_id='${owner}';
  END $$`),
 );
 if(preflight)statements.push(sql.query(oldStatement),sql.query('DROP FUNCTION tudagpx_elevation_gain(jsonb,double precision)'));
 statements.push(sql.query(`DO $$ BEGIN IF (SELECT row_to_json(g)::text FROM elevation_test_guard g) IS DISTINCT FROM (SELECT row_to_json(g)::text FROM (${fingerprintSQL}) g) THEN RAISE EXCEPTION 'Owner data changed during fixtures'; END IF; END $$`));
 const result=await sql.transaction(statements);assert.ok(result);
 const [left]=await sql`SELECT (SELECT count(*) FROM tudagpx_library_assets WHERE owner_id=${owner})+(SELECT count(*) FROM tudagpx_workspace_versions WHERE owner_id=${owner})+(SELECT count(*) FROM tudagpx_upload_parts WHERE owner_id=${owner}) AS remaining`;
 assert.equal(Number(left.remaining),0);
 if(preflight){for(const [name,body] of previous){const [row]=await sql`SELECT count(*)::int AS matches FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=${name} AND p.prosrc=${body}`;assert.equal(row.matches,1);}const [row]=await sql`SELECT to_regprocedure('tudagpx_elevation_gain(jsonb,double precision)') IS NULL AS absent`;assert.equal(row.absent,true);}
 console.log(JSON.stringify({passed:true,preflight,syntheticOnly:true,vectors:cases.length,unroundedParity:true,roundedCatalogParity:true,distanceBoundsPreviewsUnchanged:true,metadataAssetsUnchanged:true,newAndOverwriteMetrics:true,selectedOnlyProjection:true,singleHead:true,derivedOnlyRecalculation:true,idempotentRecalculation:true,rollbackGuardsVerified:['unsafe-version','missing-asset','revision-mismatch','multiple-heads'],symmetricReverseVectors:symmetric,asymmetricReverseVectors:asymmetric,cleanupRows:Number(left.remaining),definitionsVerified:preflight?14:await verifyDefinitions(sql)},null,2));
}
main().catch(e=>{console.error('Elevation SQL test failed',e.code||e.name,e.message?.replace(/postgres(?:ql)?:\/\/\S+/g,'[redacted]'),e.where?.split('\n').filter(line=>line.startsWith('PL/pgSQL')).join('\n'));process.exitCode=1;});
