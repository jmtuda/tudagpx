import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspacePatch, emptyCloudWorkspace, CURRENT_POLICY } from "../src/utils/workspacePatch.js";
for(const category of ["routes","segments"]) {
  const base={...emptyCloudWorkspace(),[category]:[{id:"r",name:"R",original:"old",originalBase64:"b2xk",...(category === "routes" ? {tracks:[[{lat:40,lon:-3},{lat:41,lon:-3}]]} : {points:[{lat:40,lon:-3},{lat:41,lon:-3}]})}]};
  test(`${category} coalesces before acknowledgement, restarts expected revision after ack`,()=>{
    const next=structuredClone(base);
    Object.assign(next[category][0],{contentRevision:2,original:"second",originalBase64:"c2Vjb25k"});
    const patch=createWorkspacePatch(base,next);
    assert.deepEqual(patch.replace,{[category]:[{id:"r",revision:0}]});
    assert.equal(patch[category][0].fields.contentRevision,2);
    assert.equal(patch[category][0].fields.original,"second");
    assert.equal(Object.hasOwn(patch[category][0].fields,"tracks"),false);
    assert.equal(createWorkspacePatch(next,structuredClone(next)),null);
    const repeat=structuredClone(next);repeat[category][0].contentRevision=3;
    assert.deepEqual(createWorkspacePatch(next,repeat).replace,{[category]:[{id:"r",revision:2}]});
    assert.throws(()=>createWorkspacePatch(repeat,next));
  });
  test(`${category} metadata delta contains no GPX and canceled/no change produces no replacement`,()=>{
    const next=structuredClone(base);Object.assign(next[category][0],{author:"Autor",technicalDifficulty:3,physicalDifficulty:null});
    assert.deepEqual(createWorkspacePatch(base,next),{[category]:[{id:"r",fields:{author:"Autor",technicalDifficulty:3,physicalDifficulty:null}}]});
    assert.equal(createWorkspacePatch(base,structuredClone(base)),null);
    next[category][0].original="unsafe";
    assert.throws(()=>createWorkspacePatch(base,next));
  });
}
test("policy remains compact-library-v2",()=>assert.equal(CURRENT_POLICY,"compact-library-v2"));
