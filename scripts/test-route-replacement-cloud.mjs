import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import assert from "node:assert/strict";
import { neon, neonConfig } from "@neondatabase/serverless";
import { handleWorkspace } from "../api/workspace.js";

// Tiny random owner only. Never run scripts that reinstall 003/004 over 005.
async function main() {
  const readMigration = (name) =>
    readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");
  const migration = readMigration("006_route_replacement.sql");
  const parse = (source) => [
    ...source.matchAll(
      /CREATE OR REPLACE FUNCTION\s+(\w+)[\s\S]*?AS \$\$([\s\S]*?)\$\$;/g,
    ),
  ];
  const definitions = parse(migration);
  assert.equal(definitions.length, 3);
  const comments = migration.match(/COMMENT ON FUNCTION[^']*'[^']*';/g) || [];
  assert.equal(
    migration
      .replace(/--[^\n]*/g, "")
      .replace(/CREATE OR REPLACE FUNCTION[\s\S]*?\$\$;/g, "")
      .replace(/COMMENT ON FUNCTION[^']*'[^']*';/g, "")
      .replace(/\b(?:BEGIN|COMMIT);/g, "")
      .trim(),
    "",
  );
  const url = execFileSync(
    "npx",
    [
      "--yes",
      "neonctl@latest",
      "connection-string",
      "production",
      "--project-id",
      "ancient-bar-91390962",
      "--pooled",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
  const operation = new AsyncLocalStorage();
  neonConfig.fetchFunction = async (...args) => {
    const response = await fetch(...args);
    const metrics = operation.getStore();
    if (metrics) {
      metrics.bytes += (await response.clone().arrayBuffer()).byteLength;
      metrics.calls++;
    }
    return response;
  };
  const sql = neon(url);
  const oldDefinitions = [
    ...parse(readMigration("003_incremental_sync.sql")),
    ...parse(readMigration("004_current_only.sql")),
    ...parse(readMigration("005_metadata_waypoints.sql")),
  ];
  const current = new Map(oldDefinitions.map((entry) => [entry[1], entry[2]]));
  const verify = async (name, bodies) => {
    const [result] =
      await sql`SELECT count(*)::int AS matches FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = ${name} AND p.prosrc = ANY(${bodies}::text[])`;
    assert.equal(result.matches, 1, `Unexpected SQL definition: ${name}`);
  };
  for (const [name, body] of current) {
    await verify(name, [
      body,
      ...definitions
        .filter((entry) => entry[1] === name)
        .map((entry) => entry[2]),
    ]);
  }
  let migrationDataUnchanged = null;
  if (process.argv.includes("--migrate")) {
    // Guard both tables in the SAME transaction, returning no payloads/owner identities.
    // SHARE locks prevent concurrent changes between the two fingerprints.
    await sql.transaction([
      sql.query("SET LOCAL lock_timeout = '10s'"),
      sql.query(
        "LOCK TABLE tudagpx_workspace_versions, tudagpx_upload_parts IN SHARE MODE",
      ),
      sql.query(`CREATE TEMP TABLE metadata_migration_guard ON COMMIT DROP AS SELECT
        (SELECT md5(coalesce(string_agg(owner_id || ':' || version::text || ':' || md5(payload::text), '|' ORDER BY owner_id, version), '')) FROM tudagpx_workspace_versions) AS heads,
        (SELECT md5(coalesce(string_agg(owner_id || ':' || upload_id || ':' || part::text || ':' || total::text || ':' || created_at::text || ':' || md5(chunk), '|' ORDER BY owner_id, upload_id, part), '')) FROM tudagpx_upload_parts) AS parts`),
      ...definitions.map(([statement]) => sql.query(statement)),
      ...comments.map((statement) => sql.query(statement)),
      sql.query(`DO $$ BEGIN IF EXISTS (SELECT 1 FROM metadata_migration_guard WHERE heads IS DISTINCT FROM
        (SELECT md5(coalesce(string_agg(owner_id || ':' || version::text || ':' || md5(payload::text), '|' ORDER BY owner_id, version), '')) FROM tudagpx_workspace_versions)
        OR parts IS DISTINCT FROM (SELECT md5(coalesce(string_agg(owner_id || ':' || upload_id || ':' || part::text || ':' || total::text || ':' || created_at::text || ':' || md5(chunk), '|' ORDER BY owner_id, upload_id, part), '')) FROM tudagpx_upload_parts))
        THEN RAISE EXCEPTION 'Definition migration changed persisted data'; END IF; END $$`),
    ]);
    migrationDataUnchanged = true;
  }
  for (const [, name, body] of definitions) await verify(name, [body]);
  const effective = new Map(current);
  for (const [, name, body] of definitions) effective.set(name, body);
  for (const [name, body] of effective) await verify(name, [body]);
  const owner = `replacement-verification-${randomUUID()}`;
  const measurements = [];
  let version = 0;
  async function api(method, body, expected, label) {
    const metrics = { bytes: 0, calls: 0 };
    let status = 200,
      result;
    await operation.run(metrics, () =>
      handleWorkspace(
        { method, body: { policy: "current-only-v1", ...body } },
        {
          status(value) {
            status = value;
            return this;
          },
          json(value) {
            result = value;
            return this;
          },
          end() {
            return this;
          },
        },
        sql,
        { id: owner },
      ),
    );
    measurements.push({
      label,
      status,
      requestBytes: Buffer.byteLength(
        JSON.stringify({ policy: "current-only-v1", ...body }),
      ),
      clientResponseBytes: Buffer.byteLength(JSON.stringify(result ?? null)),
      neonResponseBodyBytes: metrics.bytes,
      neonCalls: metrics.calls,
    });
    assert.equal(status, expected, `${label}: ${JSON.stringify(result)}`);
    return result;
  }
  async function save(patch, expected = 200, label = "patch") {
    const result = await api("PUT", { version, patch }, expected, label);
    if (expected === 200) {
      assert.equal(result.version, version + 1);
      version = result.version;
      assert.deepEqual(Object.keys(result), ["version"]);
      const [head] =
        await sql`SELECT count(*)::int AS count, max(version)::text AS version FROM tudagpx_workspace_versions WHERE owner_id = ${owner}`;
      assert.deepEqual(head, { count: 1, version: String(version) });
    }
    return result;
  }
  const points = [{lat:40,lon:-3},{lat:40.01,lon:-3.01}];
  const original = '<gpx>ñ</gpx>\r\n';
  const originalBase64 = Buffer.from(original).toString('base64');
  const route = {id:'r',name:'Ruta',tracks:[points],original,originalBase64};
  const segment = {id:'s',name:'Segmento',points,original,originalBase64};
  const draft = {id:'d',name:'Draft',points:[]};
  const data = {schema:1,routes:[route,{...route,id:'untouched'}],segments:[segment],draft:[draft],projects:[],draftName:'Test'};
  async function exactUntouched() {
    const [row] = await sql`SELECT payload->'routes'->1 = ${JSON.stringify({...route,id:'untouched'})}::jsonb AS exact FROM tudagpx_workspace_versions WHERE owner_id = ${owner}`;
    assert.equal(row.exact,true);
  }
  async function patchMetadata(category, fields, status) {
    return save(category === 'draft' ? {fields:{draft:[{...draft,...fields}]}} : {[category]:[{id:category==='routes'?'r':'s',fields}]},status,`${category} metadata ${JSON.stringify(fields)}`);
  }
  try {
    const seeded = await api('PUT',{version:0,data},200,'legacy optional fields absent');
    version=seeded.version;
    const [legacy] = await sql`SELECT payload = ${JSON.stringify(data)}::jsonb AS exact FROM tudagpx_workspace_versions WHERE owner_id = ${owner}`;
    assert.equal(legacy.exact,true);
    for (const category of ['routes','segments','draft']) {
      await patchMetadata(category,{author:'Autor ñ 🏔',technicalDifficulty:1,physicalDifficulty:5,description:'Texto',completed:false},200);
      await patchMetadata(category,{technicalDifficulty:null,physicalDifficulty:null},200);
      for (const field of ['technicalDifficulty','physicalDifficulty'])
        for (const value of [0,6,2.5,'3','NaN',false])
          await patchMetadata(category,{[field]:value},400);
      for (const fields of [{author:null},{author:1},{contentRevision:-1},{contentRevision:0.5},{contentRevision:'0'},{contentRevision:null},{contentRevision:9007199254740992}])
        await patchMetadata(category,fields,400);
    }
    for(const category of ['routes','segments']) {
      const id=category==='routes'?'r':'s';
      await save({[category]:[{id,fields:{original:'changed'}}]},400,'implicit original mutation');
      await save({[category]:[{id,fields:{contentRevision:1}}]},400,'implicit revision mutation');
      const fields={name:'Nueva ñ',original:'<gpx>new</gpx>',originalBase64:Buffer.from('<gpx>new</gpx>').toString('base64'),
        ...(category==='routes'?{tracks:[[{lat:41,lon:-3},{lat:41.01,lon:-3.01}]]}:{points:[{lat:41,lon:-3},{lat:41.01,lon:-3.01}]}),
        waypoints:[{id:'w',lat:41,lon:-3,name:'Fuente',description:'Agua'}],contentRevision:2};
      await save({replace:{[category]:[{id,revision:0}]},[category]:[{id,fields}]},200,'coalesced 0 to 2 replacement with bytes/name/waypoints');
      const [exact] = await sql`SELECT (SELECT value @> ${JSON.stringify(fields)}::jsonb FROM jsonb_array_elements(payload->${category}) WHERE value->>'id'=${id}) AS exact FROM tudagpx_workspace_versions WHERE owner_id=${owner}`;
      assert.equal(exact.exact,true);
      await exactUntouched();
      await save({replace:{[category]:[{id,revision:0}]},[category]:[{id,fields:{contentRevision:3}}]},409,'stale target');
      for (const replacement of [[{id,revision:2},{id,revision:2}],[{id:'missing',revision:0}],[{id,revision:'2'}],[{id,revision:-1}]])
        await save({replace:{[category]:replacement},[category]:[{id,fields:{contentRevision:3}}]},400,'invalid replacement');
      await save({replace:{[category]:[{id,revision:2}]}},400,'replacement missing upsert');
      await save({replace:{[category]:[{id,revision:2}]},remove:{[category]:[id]}},400,'remove overlap');
      await save({replace:{[category]:[{id,revision:2}]},[category]:[{id,fields:{contentRevision:2}}]},400,'nonincreasing revision');
      await save({replace:{[category]:[{id,revision:2}]},[category]:[{id,fields:{contentRevision:3,original:'<gpx>again</gpx>'}}]},200,'repeat after ack 2 to 3');
    }
    await patchMetadata('draft',{overwriteTarget:{collection:'routes',id:'r',revision:3},technicalDifficulty:3},200);
    for (const overwriteTarget of [{collection:'draft',id:'r',revision:0},{collection:'routes',id:'r',revision:0.5},{collection:'routes',id:'',revision:0}])
      await patchMetadata('draft',{overwriteTarget},400);
    await api('PUT',{version:version-1,patch:{}},409,'global optimistic 409');
    for(const revision of [4,5]) {
      const patch={replace:{routes:[{id:'r',revision:revision-1}]},routes:[{id:'r',fields:{contentRevision:revision,original:`<gpx>multipart${revision}</gpx>`}}]};
      const encoded=JSON.stringify(patch),cut=Math.floor(encoded.length/2),upload=randomUUID();
      for(const part of [1,0]) await api('POST',{upload,part,total:2,chunk:part?encoded.slice(cut):encoded.slice(0,cut)},200,'multipart stage');
      const result=await api('PUT',{version,upload,total:2,protocol:2},200,'multipart replacement DB only');
      version=result.version;
      assert.equal(measurements.at(-1).neonCalls,1);
      const [check]=await sql`SELECT count(*)::int AS heads, bool_and(payload->'routes'->0->'contentRevision'=${String(revision)}::jsonb) AS exact FROM tudagpx_workspace_versions WHERE owner_id=${owner}`;
      assert.deepEqual(check,{heads:1,exact:true});
      const [parts]=await sql`SELECT count(*)::int AS count FROM tudagpx_upload_parts WHERE owner_id=${owner}`;
      assert.equal(parts.count,0);
    }
    await exactUntouched();
    await save({remove:{routes:['r'],segments:['s']}},200,'explicit removal unchanged');
    const [removed]=await sql`SELECT jsonb_array_length(payload->'routes')=1 AND jsonb_array_length(payload->'segments')=0 AS exact FROM tudagpx_workspace_versions WHERE owner_id=${owner}`;
    assert.equal(removed.exact,true);
  } finally {
    await sql.transaction([
      sql`DELETE FROM tudagpx_upload_parts WHERE owner_id = ${owner}`,
      sql`DELETE FROM tudagpx_workspace_versions WHERE owner_id = ${owner}`,
    ]);
    const [cleaned] =
      await sql`SELECT (SELECT count(*)::int FROM tudagpx_upload_parts WHERE owner_id = ${owner}) AS parts, (SELECT count(*)::int FROM tudagpx_workspace_versions WHERE owner_id = ${owner}) AS heads`;
    assert.deepEqual(cleaned, { parts: 0, heads: 0 });
  }
  console.log(
    JSON.stringify(
      {
        migrationSha256: createHash("sha256").update(migration).digest("hex"),
        migrationDataUnchanged,
        definitionsExact: definitions.map((entry) => entry[1]),
        effectiveDefinitionsVerified: effective.size,
        unrelatedOriginalsExact: true,
        currentHeadCountVerified: 1,
        syntheticCleanup: { parts: 0, heads: 0 },
        measurements,
      },
      null,
      2,
    ),
  );
}
main().catch((error) => {
  // Never print child process stdout/stderr or database connection metadata.
  console.error(
    JSON.stringify({
      failed: true,
      name: error.name,
      code: error.code,
      message:
        error.name === "AssertionError"
          ? error.message
          : "Cloud verification failed (connection metadata withheld).",
    }),
  );
  process.exitCode = 1;
});
