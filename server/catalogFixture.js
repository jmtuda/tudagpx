import { stats } from "../src/utils/workspace.js";
export const points=Array.from({length:133},(_,i)=>({lat:40+i/10000,lon:-3-i/20000,ele:i%7===0?null:i%2?100.25+i:98.75+i}));
export const tracks=[points,[{lat:-90,lon:-180},{lat:90,lon:180,ele:null}],[{lat:0,lon:0,ele:0},{lat:0,lon:180,ele:0}]];
export const original="<?xml version='1.0'?><gpx>ñ 🏔</gpx>\r\n";
export const route={id:"r",name:"Unicode ñ 🏔",tracks,original,originalBase64:Buffer.from(original).toString("base64"),description:"test",waypoints:[{id:"w",lat:40,lon:-3,name:"",description:"Agua ñ"}]};
export const data={schema:1,routes:[route,{...route,id:"untouched"}],segments:[{id:"s",name:"Segment",points,original}],draft:[{id:"d",name:"Open",points:[],description:"Incomplete draft",overwriteTarget:{collection:"routes",id:"r",revision:0}}],projects:[],draftName:"Draft 🏔"};
const literal=(x)=>`'${JSON.stringify(x).replaceAll("'","''")}'::jsonb`;
export function transactionFixtureSQL(owner) {
 const expected=stats(tracks);
 return `DO $$ DECLARE v bigint; doc jsonb; summary jsonb; BEGIN
  SELECT version INTO v FROM tudagpx_save_workspace('${owner}',0,${literal(data)},false);
  SELECT payload INTO doc FROM tudagpx_workspace_versions WHERE owner_id='${owner}';
  summary:=doc->'routes'->0->'summary';
  IF abs((summary->>'km')::double precision-${expected.km})>1e-8 OR summary->>'ascent'<>'${expected.ascent}' OR summary->>'descent'<>'${expected.descent}' OR summary->>'missing'<>'${expected.missing}' THEN RAISE EXCEPTION 'Full geometry stats differ from JS'; END IF;
  IF jsonb_array_length(doc->'routes'->0->'tracks'->0)<>64 OR doc->'routes'->0->'tracks'->0->0<>${literal(points[0])} OR doc->'routes'->0->'tracks'->0->63<>${literal(points.at(-1))} OR jsonb_array_length(doc->'routes'->0->'tracks')<>3 THEN RAISE EXCEPTION 'Preview contract failed'; END IF;
  IF doc->'draft'<>${literal(data.draft)} OR doc->'routes'->0 ? 'originalBase64' OR doc->'routes'->0 ? 'original' THEN RAISE EXCEPTION 'Draft or original storage failed'; END IF;
  IF (SELECT content->>'originalBase64' FROM tudagpx_library_assets WHERE owner_id='${owner}' AND collection='segments' AND item_id='s')<> '${Buffer.from(original).toString('base64')}' THEN RAISE EXCEPTION 'UTF8 legacy bytes changed'; END IF;
  PERFORM tudagpx_save_workspace('${owner}',1,'{"routes":[{"id":"r","fields":{"name":"Metadata"}}]}'::jsonb,true);
  PERFORM tudagpx_save_workspace('${owner}',2,'{"replace":{"routes":[{"id":"r","revision":0}]},"routes":[{"id":"r","fields":{"contentRevision":2,"tracks":[[{"lat":0,"lon":0},{"lat":1,"lon":1}]]}}]}'::jsonb,true);
  PERFORM tudagpx_save_workspace('${owner}',3,'{"remove":{"routes":["r"]}}'::jsonb,true);
  IF EXISTS(SELECT 1 FROM tudagpx_library_assets WHERE owner_id='${owner}' AND collection='routes' AND item_id='r') THEN RAISE EXCEPTION 'Removed asset survived'; END IF;
  DELETE FROM tudagpx_library_assets WHERE owner_id='${owner}';
  DELETE FROM tudagpx_workspace_versions WHERE owner_id='${owner}';
  DELETE FROM tudagpx_upload_parts WHERE owner_id='${owner}';
 END $$`;
}
