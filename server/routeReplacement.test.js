import test from "node:test";
import assert from "node:assert/strict";
import { validateChange } from "./workspaceTransport.js";
import { validateRouteMetadata } from "../src/utils/routeMetadata.js";
import { validateWorkspace } from "../src/utils/workspace.js";

const points = [{lat:40,lon:-3},{lat:41,lon:-3}];
const base = () => ({schema:1,routes:[{id:"r",name:"R",tracks:[points],original:"old",originalBase64:"b2xk"}],segments:[{id:"s",name:"S",points}],draft:[],projects:[],draftName:"D"});
for (const category of ["routes","segments"]) {
  const id = category === "routes" ? "r" : "s";
  test(`${category}: explicit coalesced replacement; repeat after ack; stale, invalid, rollback`, () => {
    const previous=base(), next=structuredClone(previous);
    Object.assign(next[category][0], {contentRevision:2, original:"new",originalBase64:"bmV3",waypoints:[{id:"w",lat:41,lon:-3,name:"Fuente",description:"Agua"}]});
    const replace = {[category]:[{id,revision:0}]};
    validateChange(next,previous,{replace});
    assert.throws(()=>validateChange(next,previous));
    const repeat=structuredClone(next);
    repeat[category][0].contentRevision=3;
    validateChange(repeat,next,{replace:{[category]:[{id,revision:2}]}});
    assert.throws(()=>validateChange(repeat,next,{replace}),{code:"40001"});
    for (const entries of [[{id,revision:0},{id,revision:0}],[{id:"missing",revision:0}],[{id,revision:-1}],[{id,revision:"0"}],[{id,revision:0.1}], [null]])
      assert.throws(()=>validateChange(next,previous,{replace:{[category]:entries}}));
    assert.throws(()=>validateChange(next,previous,{replace,remove:{[category]:[id]}}));
    assert.throws(()=>validateChange(previous,previous,{replace}));
    const tampered=structuredClone(next);
    tampered[category === "routes" ? "segments" : "routes"][0].original="unsafe";
    assert.throws(()=>validateChange(tampered,previous,{replace}));
  });
  test(`${category}: implicit protected fields cannot mutate; metadata and explicit removal work`, () => {
    const previous=base();
    for(const field of ["original","originalBase64","tracks","points","waypoints","contentRevision"]) {
      const next=structuredClone(previous);
      next[category][0][field]=field === "contentRevision" ? 1 : field === "waypoints" ? [{id:"w",lat:40,lon:-3,name:"W",description:"D"}] : field === "tracks" ? [[{lat:42,lon:-3}]] : field === "points" ? [{lat:42,lon:-3}] : "bmV3";
      assert.throws(()=>validateChange(next,previous));
    }
    const metadata=structuredClone(previous);
    Object.assign(metadata[category][0],{author:"ñ",technicalDifficulty:5,physicalDifficulty:null,contentRevision:0});
    validateChange(metadata,previous);
    const removed=structuredClone(previous);removed[category]=[];
    validateChange(removed,previous,{remove:{[category]:[id]}});
    assert.throws(()=>validateChange(removed,previous));
  });
}

test("metadata pure schema accepts legacy/null ratings and rejects noninteger/nonfinite values",()=>{
  for(const item of [{},{author:""},{technicalDifficulty:null,physicalDifficulty:5},{contentRevision:0},{contentRevision:Number.MAX_SAFE_INTEGER}]) validateRouteMetadata(item);
  for(const field of ["technicalDifficulty","physicalDifficulty"])
    for(const value of [0,6,2.5,"3","NaN",NaN,Infinity,false,{},[]])
      assert.throws(()=>validateRouteMetadata({[field]:value}));
  for(const value of [-1,0.5,"0",null,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])
    assert.throws(()=>validateRouteMetadata({contentRevision:value}));
  for(const value of [null,1,false]) assert.throws(()=>validateRouteMetadata({author:value}));
});
test("draft metadata and overwrite target validation, forbidden target outside draft",()=>{
  for(const target of [null,{collection:"routes",id:"r",revision:0},{collection:"segments",id:"s",revision:2}]) {
    const doc=base();doc.draft=[{id:"d",name:"Draft",points:[],overwriteTarget:target,technicalDifficulty:null,physicalDifficulty:3}];validateWorkspace(doc);
  }
  for(const target of [{collection:"draft",id:"r",revision:0},{collection:"routes",id:" ",revision:0},{collection:"routes",id:"r",revision:0.2},{collection:"routes",id:"r",revision:0,extra:true}]) {
    const doc=base();doc.draft=[{id:"d",name:"Draft",points:[],overwriteTarget:target}];assert.throws(()=>validateWorkspace(doc));
  }
  const doc=base();doc.routes[0].overwriteTarget=null;assert.throws(()=>validateWorkspace(doc));
  doc.routes[0].overwriteTarget=undefined;delete doc.routes[0].overwriteTarget;
  doc.draft=[{id:"d",name:"Draft",points:[],technicalDifficulty:NaN}];assert.throws(()=>validateWorkspace(doc));
});
