import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { Pool, neonConfig } from "@neondatabase/serverless";

// Storage-only maintenance after the lossless catalog migration. No DELETE,
// UPDATE, history pruning, recovery-policy changes or workspace rewriting.
assert.ok(process.argv.includes("--confirm-storage-only"), "Requires explicit storage-only compaction authorization");
const connectionString = execFileSync("npx", ["--yes", "neonctl@latest", "connection-string", "production", "--project-id", "ancient-bar-91390962"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
neonConfig.webSocketConstructor = WebSocket;
const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 15000 });
let client;
const fingerprintSQL = `SELECT
  (SELECT count(*)::int FROM tudagpx_workspace_versions) AS heads,
  (SELECT count(DISTINCT owner_id)::int FROM tudagpx_workspace_versions) AS owners,
  (SELECT count(*)::int FROM tudagpx_library_assets) AS assets,
  (SELECT count(*)::int FROM tudagpx_upload_parts) AS staged_parts,
  (SELECT md5(coalesce(string_agg(owner_id||':'||version||':'||md5(payload::text),'|' ORDER BY owner_id),'')) FROM tudagpx_workspace_versions) AS head_hash,
  (SELECT md5(coalesce(string_agg(owner_id||':'||collection||':'||item_id||':'||content_revision||':'||md5(content::text),'|' ORDER BY owner_id,collection,item_id),'')) FROM tudagpx_library_assets) AS asset_hash`;
const sizeSQL = `SELECT pg_total_relation_size('tudagpx_workspace_versions')::text AS head_relation_bytes,
  pg_total_relation_size('tudagpx_library_assets')::text AS asset_relation_bytes,
  pg_total_relation_size('tudagpx_upload_parts')::text AS staged_relation_bytes,
  pg_database_size(current_database())::text AS database_bytes`;
try {
  client = await pool.connect();
  await client.query("SET lock_timeout='10s'");
  await client.query("SET statement_timeout='120s'");
  // Use the writer's exact advisory key. Session locks survive VACUUM's
  // separate transactions and are released even if any assertion fails.
  await client.query(`DO $$ DECLARE item record; BEGIN
    FOR item IN SELECT DISTINCT owner_id FROM tudagpx_workspace_versions ORDER BY owner_id LOOP
      PERFORM pg_advisory_lock(hashtextextended(item.owner_id,0));
    END LOOP;
  END $$`);
  const before = (await client.query(fingerprintSQL)).rows[0];
  assert.equal(before.heads, 1, "Unexpected head count; maintenance aborted");
  assert.equal(before.owners, 1, "Unexpected owner scope; maintenance aborted");
  assert.equal(before.staged_parts, 0, "An upload is in progress; maintenance aborted");
  const beforeSize = (await client.query(sizeSQL)).rows[0];
  for (const table of ["tudagpx_workspace_versions", "tudagpx_library_assets", "tudagpx_upload_parts"])
    await client.query(`VACUUM (FULL, ANALYZE) public.${table}`);
  const after = (await client.query(fingerprintSQL)).rows[0];
  assert.deepEqual(after, before, "Data changed during storage-only compaction");
  console.log(JSON.stringify({ operation: "storage-only-compaction", dataAndCountsUnchanged: true, fingerprints: after, before: beforeSize, after: (await client.query(sizeSQL)).rows[0], note: "Only relation allocation reclaimed; provider branch quota measured separately. No owner payload downloaded." }, null, 2));
} finally {
  if (client) {
    try { await client.query("SELECT pg_advisory_unlock_all()"); }
    finally { client.release(); }
  }
  await pool.end();
}
