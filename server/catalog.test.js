import test from "node:test";
import assert from "node:assert/strict";
import { assetQuery, validDownloadPart, MAX_DOWNLOAD_PARTS, DOWNLOAD_PART_SIZE, CATALOG_POLICY } from "./catalog.js";
import { splitStatements, effectiveDefinitions, migrationSource } from "./catalogMigration.js";
import { handleWorkspace } from "../api/workspace.js";

test("download bounds independent of 1024-part upload cap",()=>{
 assert.equal(DOWNLOAD_PART_SIZE,512000);assert.equal(MAX_DOWNLOAD_PARTS,10000);
 for(const n of [0,1023,1024,9999])assert.equal(validDownloadPart(n),true);
 for(const n of [-1,0.5,NaN,Infinity,10000])assert.equal(validDownloadPart(n),false);
});
test("asset target requires explicit projection, identity and pinned revision",()=>{
 assert.equal(assetQuery({metadata:"1"}),null);
 for(const collection of ["routes","segments"])for(const content of ["geometry","original","full"]){
  assert.deepEqual(assetQuery({collection,item:"ñ/🏔",content,metadata:"1"}),{collection,id:"ñ/🏔",content});
  assert.ok(assetQuery({collection,item:"r",content,revision:"0",part:"0"}));
 }
 for(const query of [{item:"r"},{collection:"draft",item:"r",content:"full",metadata:"1"},{collection:"routes",item:"",content:"full",metadata:"1"},{collection:"routes",item:"r",content:"full",revision:"-1"},{collection:"routes",item:"r",content:"full",revision:"0.5"},{collection:"routes",item:"r",content:"full"}])assert.throws(()=>assetQuery(query));
});
test("migration splitter preserves SQL bodies and quoted semicolons",()=>{
 assert.deepEqual(splitStatements("SELECT ';'; -- comment ;\n DO $$ BEGIN PERFORM ';'; END $$;"),["SELECT ';';"," -- comment ;\n DO $$ BEGIN PERFORM ';'; END $$;"]);
 assert.equal(effectiveDefinitions().size,14);assert.ok(splitStatements(migrationSource).length>5);
 assert.throws(()=>splitStatements("SELECT 'unclosed"));
});
test("legacy writes are fenced before any database query",async()=>{
 for(const method of ["POST","PUT"]){let status,result;await handleWorkspace({method,body:{policy:"current-only-v1"}},{status(n){status=n;return this;},json(x){result=x;return this;}},()=>{throw new Error("must not query")},{id:"test"});assert.equal(status,409);assert.ok(result.error);}
 assert.equal(CATALOG_POLICY,"compact-library-v2");
});
