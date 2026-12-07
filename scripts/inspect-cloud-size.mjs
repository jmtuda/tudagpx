import { cloudSQL } from "../server/catalogCloud.js";
import { verifyDefinitions, aggregateSQL } from "../server/catalogMigration.js";
const sql=cloudSQL();
const effectiveFunctionCount=await verifyDefinitions(sql);
const [storage]=await sql.query(aggregateSQL);
const [summary]=await sql`SELECT count(*)::int AS owners,
 coalesce(sum(jsonb_array_length(payload->'routes')),0)::int AS routes,
 coalesce(sum(jsonb_array_length(payload->'segments')),0)::int AS segments,
 coalesce(sum(jsonb_array_length(payload->'draft')),0)::int AS drafts,
 coalesce(sum(jsonb_array_length(payload->'projects')),0)::int AS projects,
 bool_and(NOT jsonb_path_exists(payload,'$.routes[*].originalBase64') AND NOT jsonb_path_exists(payload,'$.routes[*].original')
   AND NOT jsonb_path_exists(payload,'$.segments[*].originalBase64') AND NOT jsonb_path_exists(payload,'$.segments[*].original')) AS library_originals_absent_from_heads
 FROM tudagpx_workspace_versions`;
const [fingerprints]=await sql`SELECT md5(coalesce(string_agg(owner_id||':'||version||':'||md5(payload::text),'|' ORDER BY owner_id),'')) AS heads,
 (SELECT md5(coalesce(string_agg(owner_id||':'||collection||':'||item_id||':'||content_revision||':'||md5(content::text),'|' ORDER BY owner_id,collection,item_id),'')) FROM tudagpx_library_assets) AS assets FROM tudagpx_workspace_versions`;
const [invariants]=await sql`SELECT
 (SELECT count(*)::int FROM tudagpx_workspace_versions v CROSS JOIN LATERAL jsonb_array_elements(v.payload->'routes'||v.payload->'segments') i WHERE i->'contentStored' IS DISTINCT FROM 'true'::jsonb) AS noncompact_items,
 (SELECT count(*)::int FROM tudagpx_library_assets a WHERE NOT EXISTS(SELECT 1 FROM tudagpx_workspace_versions v CROSS JOIN LATERAL jsonb_array_elements(v.payload->a.collection) i WHERE v.owner_id=a.owner_id AND i->>'id'=a.item_id AND coalesce((i->>'contentRevision')::bigint,0)=a.content_revision)) AS orphan_or_revision_mismatched_assets,
 (SELECT coalesce(sum(pg_column_size(payload)),0)::text FROM tudagpx_workspace_versions) AS head_column_bytes,
 (SELECT coalesce(sum(pg_column_size(content)),0)::text FROM tudagpx_library_assets) AS asset_column_bytes`;
console.log(JSON.stringify({policy:"compact-library-v2",summary,storage,invariants,fingerprints,migrationDefinitionsVerified:true,effectiveFunctionCount,note:"Read-only aggregates and hashes. JSON bytes, compressed column bytes, allocated relations and database size are distinct; provider quota not measured."},null,2));
