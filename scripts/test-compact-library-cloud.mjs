import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { neonConfig } from "@neondatabase/serverless";
import { cloudSQL } from "../server/catalogCloud.js";
import { verifyDefinitions } from "../server/catalogMigration.js";
import { data, route, points, tracks, original } from "../server/catalogFixture.js";
import { stats } from "../src/utils/workspace.js";
import { ELEVATION_METHOD } from "../src/utils/elevationGain.js";
import { handleWorkspace } from "../api/workspace.js";
import { CATALOG_POLICY, DOWNLOAD_PART_SIZE } from "../server/catalog.js";
import { createRemoteStore } from "../src/utils/workspaceTransfer.js";

async function main() {
 const sql=cloudSQL(), owner=`compact-api-verification-${randomUUID()}`, operations=[], scope=new AsyncLocalStorage();
 neonConfig.fetchFunction=async (...args)=>{const response=await fetch(...args);const m=scope.getStore();if(m){m.bytes+=(await response.clone().arrayBuffer()).byteLength;m.calls++;}return response;};
 const definitionCount=await verifyDefinitions(sql);
 let version=0;
 async function api(method,body={},query={},expected=200,who=owner) {
  let status=200,result;const metrics={bytes:0,calls:0};
  await scope.run(metrics,()=>handleWorkspace({method,body:{policy:CATALOG_POLICY,...body},query},{status(n){status=n;return this;},json(x){result=x;return this;},end(){return this;}},sql,{id:who}));
  operations.push({method,status,neonCalls:metrics.calls,neonResponseBodyBytes:metrics.bytes});
  assert.equal(status,expected,`${method} ${JSON.stringify(query)}: ${JSON.stringify(result)}`);
  return result;
 }
 async function save(patch,expected=200){const out=await api("PUT",{version,patch},{},expected);if(expected===200){assert.equal(out.version,version+1);version=out.version;assert.deepEqual(Object.keys(out),["version"]);}return out;}
 async function head(){const meta=await api("GET",{}, {metadata:"1"});assert.equal(meta.policy,CATALOG_POLICY);assert.equal(meta.partSize,DOWNLOAD_PART_SIZE);let text="";for(let part=0;part<meta.parts;part++)text+=(await api("GET",{},{version:String(meta.version),part:String(part)})).chunk;return JSON.parse(text);}
 async function asset(collection,id,content="full") {const q={collection,item:id,content};const meta=await api("GET",{},{...q,metadata:"1"});let text="";for(let part=0;part<meta.parts;part++)text+=(await api("GET",{},{...q,revision:String(meta.contentRevision),part:String(part)})).chunk;return {value:JSON.parse(text),revision:meta.contentRevision};}
 async function fingerprints(){return (await sql`SELECT md5(coalesce(string_agg(collection||item_id||content_revision||content::text,'|' ORDER BY collection,item_id),'')) AS assets FROM tudagpx_library_assets WHERE owner_id=${owner}`)[0].assets;}
 try {
  await api("PUT",{policy:"current-only-v1",version:0,data},{},409);
  await api("POST",{policy:"current-only-v1",upload:randomUUID(),part:0,total:1,chunk:"{}"},{},409);
  assert.equal(operations.at(-1).neonCalls,0);
  version=(await api("PUT",{version:0,data})).version;
  let doc=await head();
  assert.deepEqual(doc.draft,data.draft);assert.deepEqual(doc.routes.map(i=>i.id),["r","untouched"]);
  assert.equal(doc.routes[0].tracks,undefined);assert.equal(doc.segments[0].points,undefined);
  assert.deepEqual(doc.routes[0].bounds,{north:90,south:-90,east:180,west:-180});
  const expectedStats=stats(tracks);assert.ok(Math.abs(doc.routes[0].summary.km-expectedStats.km)<1e-8);for(const field of ["ascent","descent","missing"])assert.equal(doc.routes[0].summary[field],expectedStats[field]);
  for(const item of [...doc.routes,...doc.segments])assert.equal(item.summary.elevationMethod,ELEVATION_METHOD);
  assert.ok(!("original" in doc.routes[0])&&!("originalBase64" in doc.routes[0]));
  assert.deepEqual((await asset("routes","r","geometry")).value,{tracks});
  assert.deepEqual((await asset("routes","r","original")).value,{originalBase64:route.originalBase64});
  assert.deepEqual((await asset("segments","s","full")).value,{points,originalBase64:Buffer.from(original).toString("base64")});
  const assetHash=await fingerprints();
  await save({routes:[{id:"r",fields:{name:"Metadata ñ",author:"Author",technicalDifficulty:5,physicalDifficulty:null,completed:true,description:"Changed",contentStored:true}}],fields:{draft:data.draft,draftName:"New draft"}});
  assert.equal(await fingerprints(),assetHash,"metadata must not touch canonical assets");
  for(const fields of [{tracks:[[{lat:0,lon:0}]]},{original:"mutation"},{originalBase64:"mutation"},{contentRevision:1},{summary:{km:0}},{bounds:{north:0}},{contentStored:false},{technicalDifficulty:0},{physicalDifficulty:2.5},{author:null},{waypoints:[]}])await save({routes:[{id:"r",fields}]},400);
  assert.equal(await fingerprints(),assetHash,"rejected writes rolled back exactly");
  const replacement={contentRevision:3,tracks:[[{lat:1,lon:2,ele:null},{lat:2,lon:3,ele:20}]],original:"<gpx>New ñ 🏔</gpx>",waypoints:[]};
  await save({replace:{routes:[{id:"r",revision:0}]},routes:[{id:"r",fields:replacement}]});
  const overwritten=(await head()).routes.find(item=>item.id==="r");
  assert.deepEqual(overwritten.summary,{...stats(replacement.tracks),elevationMethod:ELEVATION_METHOD});
  assert.equal((await asset("routes","r")).revision,3);assert.equal((await asset("routes","r","original")).value.originalBase64,Buffer.from(replacement.original).toString("base64"));
  await api("GET",{},{collection:"routes",item:"r",content:"geometry",revision:"0",part:"0"},409);
  await save({replace:{routes:[{id:"r",revision:0}]},routes:[{id:"r",fields:{contentRevision:4}}]},409);
  await save({replace:{routes:[{id:"r",revision:3}]},routes:[{id:"r",fields:{contentRevision:3}}]},400);
  const encoded=JSON.stringify({routes:[{id:"new",fields:{...route,id:"new",original:undefined}}]}),upload=randomUUID();
  const chunks=[encoded.slice(0,200),encoded.slice(200)];
  for(const part of [1,0])await api("POST",{upload,part,total:2,chunk:chunks[part]});
  await api("POST",{upload,part:0,total:2,chunk:"conflict"},{},400);
  version=(await api("PUT",{version,upload,total:2,protocol:2})).version;assert.equal(operations.at(-1).neonCalls,1);
  assert.deepEqual((await asset("routes","new","geometry")).value,{tracks});
  const incomplete=randomUUID();await api("POST",{upload:incomplete,part:0,total:2,chunk:"{}"});
  await api("PUT",{version,upload:incomplete,total:2,protocol:2},{},400);
  const stale=randomUUID();await api("POST",{upload:stale,part:0,total:1,chunk:"{}"});
  await sql`UPDATE tudagpx_upload_parts SET created_at=now()-interval '25 hours' WHERE owner_id=${owner} AND upload_id=${stale}`;
  await api("PUT",{version,upload:stale,total:1,protocol:2},{},400);
  await api("PUT",{version:version-1,patch:{}},{},409);
  await save({remove:{routes:["r","new"],segments:["s"]}});
  await api("GET",{},{collection:"routes",item:"r",content:"full",metadata:"1"},404);
  const [remaining]=await sql`SELECT count(*)::int AS count FROM tudagpx_library_assets WHERE owner_id=${owner}`;assert.equal(remaining.count,1);
  await api("GET",{},{collection:"routes",item:"untouched",content:"full",metadata:"1"},404,`${owner}-other`);
  for(const content of ["geometry","original","full"]) {
   const q={collection:"routes",item:"untouched",content,revision:"0"};
   await api("GET",{},{...q,part:"9999"},404);await api("GET",{},{...q,part:"10000"},400);
  }
  await api("GET",{},{version:String(version),part:"9999"},404);
  await api("GET",{},{version:String(version-1),part:"0"},404);
  doc=await head();assert.deepEqual(doc.routes.map(i=>i.id),["untouched"]);assert.deepEqual(doc.draft,data.draft);
  // Unicode part boundary exercised with synthetic text only, not owner library.
  const largeOriginal="ñ🏔".repeat(130000),largeBase64=Buffer.from(largeOriginal).toString("base64");
  const largeItem={id:"boundary",name:"Boundary",tracks:[[{lat:0,lon:0},{lat:1,lon:1}]],originalBase64:largeBase64};
  const patchText=JSON.stringify({routes:[{id:"boundary",fields:largeItem}]}),largeUpload=randomUUID(),parts=[];
  for(let offset=0;offset<patchText.length;offset+=128000)parts.push(patchText.slice(offset,offset+128000));
  for(let part=0;part<parts.length;part++)await api("POST",{upload:largeUpload,part,total:parts.length,chunk:parts[part]});
  version=(await api("PUT",{version,upload:largeUpload,total:parts.length,protocol:2})).version;
  assert.equal((await api("GET",{},{collection:"routes",item:"boundary",content:"original",metadata:"1"})).parts,3);
  assert.equal((await asset("routes","boundary","original")).value.originalBase64,largeBase64);
  await save({remove:{routes:["boundary"]}});
  // Real client -> production handler -> actual Neon, still synthetic owner only.
  const remote=createRemoteStore(async (url,options)=>Response.json(await api(options.method,
    options.body ? JSON.parse(options.body) : {},Object.fromEntries(new URL(url,"https://fixture.invalid").searchParams))));
  const catalog=await remote.load();
  const full=await remote.loadItem({...catalog.routes[0],kind:"route"},{full:true});
  assert.deepEqual(full.tracks,tracks);assert.equal(full.originalBase64,route.originalBase64);
  const {contentStored:_stored,summary:_summary,bounds:_bounds,...replacementMetadata}=catalog.routes[0];
  const clientReplacement={...replacementMetadata,contentRevision:1,tracks:tracks.map(track=>[...track].reverse()),originalBase64:Buffer.from("Explicit client replacement ñ").toString("base64")};
  const replacedCatalog=await remote.save({...catalog,routes:[clientReplacement]});
  const reopened=await remote.loadItem({...replacedCatalog.routes[0],kind:"route"},{full:true});
  assert.deepEqual(reopened.tracks,clientReplacement.tracks);assert.equal(reopened.originalBase64,clientReplacement.originalBase64);
  const clientSegment={id:"client-segment",name:"Segment without GPX original",points:points.slice(0,2),description:"",waypoints:[]};
  const clientSaved=await remote.save({...replacedCatalog,segments:[clientSegment]});
  const fullSegment=await remote.loadItem({...clientSaved.segments[0],kind:"segment"},{full:true});
  assert.deepEqual(fullSegment.points,clientSegment.points);assert.equal(fullSegment.originalBase64,undefined);
  await remote.save({...clientSaved,segments:[]});
  version=(await api("GET",{},{metadata:"1"})).version;
  // 400-route catalog: edits still commit once and leave all canonical assets unchanged.
  const bulk=Array.from({length:400},(_,i)=>({id:`bulk-${i}`,fields:{id:`bulk-${i}`,name:`Route ${i} ñ`,tracks:[[{lat:40,lon:-3},{lat:40.01,lon:-3.01}]],originalBase64:route.originalBase64}}));
  await save({routes:bulk});
  const bulkHash=await fingerprints();
  await save({routes:[{id:"bulk-200",fields:{description:"Metadata only in 400-route library"}}]});
  assert.equal(operations.at(-1).neonCalls,1);assert.equal(await fingerprints(),bulkHash);
  const bulkHead=await head();assert.equal(bulkHead.routes.length,401);
  const [bulkAssets]=await sql`SELECT count(*)::int AS count FROM tudagpx_library_assets WHERE owner_id=${owner}`;assert.equal(bulkAssets.count,401);
  console.log(JSON.stringify({passed:true,definitionCount,operations:operations.length,fixtureOnly:true,bulkCatalogRoutes:400,metadataAssetHashesUnchanged:true,neonResponseBodyBytes:operations.reduce((n,x)=>n+x.neonResponseBodyBytes,0),singleSQLCommitCalls:1},null,2));
 } finally {
  await sql.transaction([sql`DELETE FROM tudagpx_upload_parts WHERE owner_id=${owner}`,sql`DELETE FROM tudagpx_library_assets WHERE owner_id=${owner}`,sql`DELETE FROM tudagpx_workspace_versions WHERE owner_id=${owner}`]);
  const [left]=await sql`SELECT (SELECT count(*) FROM tudagpx_upload_parts WHERE owner_id=${owner})+(SELECT count(*) FROM tudagpx_library_assets WHERE owner_id=${owner})+(SELECT count(*) FROM tudagpx_workspace_versions WHERE owner_id=${owner}) AS remaining`;
  assert.equal(Number(left.remaining),0);console.log("Synthetic owner cleanup verified: 0 rows");
 }
}
main().catch(e=>{console.error("Compact library test failed",e.code||e.name,e.message);process.exitCode=1;});
