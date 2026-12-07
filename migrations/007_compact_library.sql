-- Library assets are current-only. Draft stays byte-for-byte unchanged in the head.
-- Applied by migrate-compact-library.mjs with transaction guards, never standalone over unknown definitions.
CREATE TABLE IF NOT EXISTS tudagpx_library_assets (
 owner_id text NOT NULL, collection text NOT NULL CHECK(collection IN ('routes','segments')),
 item_id text NOT NULL, content_revision bigint NOT NULL CHECK(content_revision >= 0), content jsonb NOT NULL,
 PRIMARY KEY(owner_id,collection,item_id)
);
CREATE OR REPLACE FUNCTION tudagpx_normalize_original(item jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE WHEN item ? 'original' AND NOT item ? 'originalBase64'
 THEN (item - 'original') || jsonb_build_object('originalBase64',replace(encode(convert_to(item->>'original','UTF8'),'base64'),E'\n',''))
 ELSE item - 'original' END
$$;
CREATE OR REPLACE FUNCTION tudagpx_asset_content(item jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT coalesce(jsonb_object_agg(key,value),'{}'::jsonb) FROM jsonb_each(tudagpx_normalize_original(item))
 WHERE key IN ('tracks','points','originalBase64')
$$;
CREATE OR REPLACE FUNCTION tudagpx_preview(points jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT coalesce(jsonb_agg(value ORDER BY ord),'[]'::jsonb)
 FROM jsonb_array_elements(points) WITH ORDINALITY p(value,ord)
 WHERE jsonb_array_length(points) <= 64 OR ord IN
 (SELECT 1 + floor(i::numeric * (jsonb_array_length(points)-1) / 63)::bigint FROM generate_series(0,63) i)
$$;
CREATE OR REPLACE FUNCTION tudagpx_catalog_item(item jsonb, category text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE tracks jsonb; track jsonb; p jsonb; prev jsonb; previews jsonb := '[]';
 meters double precision := 0; uphill double precision := 0; downhill double precision := 0;
 missing integer := 0; r double precision := pi()/180; h double precision; elevation double precision;
 north double precision; south double precision; east double precision; west double precision;
BEGIN
 tracks := CASE WHEN category='routes' THEN item->'tracks' ELSE jsonb_build_array(item->'points') END;
 FOR track IN SELECT value FROM jsonb_array_elements(tracks) LOOP
  previews := previews || jsonb_build_array(tudagpx_preview(track)); prev := NULL;
  FOR p IN SELECT value FROM jsonb_array_elements(track) LOOP
   north := greatest(north,(p->>'lat')::double precision); south := least(south,(p->>'lat')::double precision);
   east := greatest(east,(p->>'lon')::double precision); west := least(west,(p->>'lon')::double precision);
   IF jsonb_typeof(p->'ele') IS DISTINCT FROM 'number' THEN missing := missing+1; END IF;
   IF prev IS NOT NULL THEN
    h := sin((((p->>'lat')::double precision-(prev->>'lat')::double precision)*r)/2)^2
      + cos((prev->>'lat')::double precision*r)*cos((p->>'lat')::double precision*r)
      * sin((((p->>'lon')::double precision-(prev->>'lon')::double precision)*r)/2)^2;
    meters := meters + 6371000*2*atan2(sqrt(h),sqrt(greatest(0,1-h)));
    IF jsonb_typeof(p->'ele')='number' AND jsonb_typeof(prev->'ele')='number' THEN
     elevation := (p->>'ele')::double precision-(prev->>'ele')::double precision;
     uphill := uphill+greatest(0,elevation); downhill := downhill+greatest(0,-elevation);
    END IF;
   END IF;
   prev := p;
  END LOOP;
 END LOOP;
 RETURN (item - ARRAY['original','originalBase64','tracks','points']) || jsonb_build_object(
  'contentStored',true, CASE WHEN category='routes' THEN 'tracks' ELSE 'points' END,
  CASE WHEN category='routes' THEN previews ELSE previews->0 END,
  'summary',jsonb_build_object('km',meters/1000,'ascent',floor(uphill+0.5),'descent',floor(downhill+0.5),'missing',missing),
  'bounds',jsonb_build_object('north',north,'south',south,'east',east,'west',west));
END $$;
-- Keep the audited 006 commit implementation, operating on the SMALL catalog only.
DO $$ BEGIN
 IF to_regprocedure('tudagpx_commit_catalog(text,bigint,jsonb,boolean,text,integer)') IS NULL THEN
  ALTER FUNCTION tudagpx_save_workspace(text,bigint,jsonb,boolean,text,integer) RENAME TO tudagpx_commit_catalog;
 END IF;
END $$;
CREATE OR REPLACE FUNCTION tudagpx_save_workspace(
 p_owner text,p_version bigint,p_document jsonb,p_patch boolean DEFAULT false,p_upload text DEFAULT NULL,p_total integer DEFAULT NULL
) RETURNS TABLE(version bigint) LANGUAGE plpgsql AS $$
DECLARE previous jsonb; current_version bigint; category text; entry jsonb; old jsonb; candidate jsonb;
 changes jsonb; transformed jsonb; entries jsonb; asset jsonb; replacement boolean; canonical boolean;
 part_count integer; valid_parts boolean; assembled text; saved_version bigint;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_owner,0));
 SELECT v.version,v.payload INTO current_version,previous FROM tudagpx_workspace_versions v WHERE owner_id=p_owner ORDER BY v.version DESC LIMIT 1;
 IF p_version IS NULL OR p_version <> coalesce(current_version,0) THEN RAISE EXCEPTION 'Conflicto de versiones.' USING ERRCODE='40001'; END IF;
 IF p_upload IS NOT NULL THEN
  IF p_upload !~ '^[a-f0-9-]{36}$' OR p_total IS NULL OR p_total NOT BETWEEN 1 AND 1024 THEN RAISE EXCEPTION 'Carga inválida.' USING ERRCODE='22023'; END IF;
  SELECT count(*)::int,bool_and(u.total=p_total AND u.part>=0 AND u.part<p_total AND u.created_at>now()-interval '24 hours'),string_agg(u.chunk,'' ORDER BY u.part)
  INTO part_count,valid_parts,assembled FROM tudagpx_upload_parts u WHERE owner_id=p_owner AND upload_id=p_upload;
  IF part_count<>p_total OR valid_parts IS DISTINCT FROM true THEN RAISE EXCEPTION 'Carga incompleta o caducada.' USING ERRCODE='22023'; END IF;
  p_document:=assembled::jsonb;
 END IF;
 -- A first full import is supported; subsequent writes must be explicit field patches.
 IF NOT p_patch AND previous IS NOT NULL THEN RAISE EXCEPTION 'Usa sincronización incremental.' USING ERRCODE='22023'; END IF;
 transformed:=p_document;
 FOREACH category IN ARRAY ARRAY['routes','segments'] LOOP
  entries:='[]';
  FOR entry IN SELECT value FROM jsonb_array_elements(coalesce(p_document->category,'[]')) LOOP
   IF p_patch THEN
    changes:=entry->'fields';
    IF jsonb_typeof(changes) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Campos inválidos.' USING ERRCODE='22023'; END IF;
    SELECT value INTO old FROM jsonb_array_elements(previous->category) WHERE value->>'id'=entry->>'id';
    replacement:=EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(p_document->'replace'->category,'[]')) x WHERE x->>'id'=entry->>'id');
    candidate:=coalesce(old,'{}')||changes||jsonb_build_object('id',entry->>'id');
   ELSE changes:=entry; old:=NULL; replacement:=false; candidate:=entry; END IF;
   canonical:=old IS NULL OR replacement;
   IF canonical THEN
    -- Only changed canonical items are fully validated. Never hydrate the entire library.
    IF old IS NOT NULL THEN
     SELECT content INTO asset FROM tudagpx_library_assets WHERE owner_id=p_owner AND collection=category AND item_id=entry->>'id';
     candidate:=old||asset||changes||jsonb_build_object('id',entry->>'id');
     -- XML-only explicit replacement supersedes the old base64, rather than silently retaining it.
     IF changes ? 'original' AND NOT changes ? 'originalBase64' THEN candidate:=candidate-'originalBase64'; END IF;
    END IF;
    PERFORM tudagpx_validate_current_workspace(jsonb_build_object('schema',1,'draftName','','draft','[]'::jsonb,'projects','[]'::jsonb,
      'routes',CASE WHEN category='routes' THEN jsonb_build_array(candidate) ELSE '[]'::jsonb END,
      'segments',CASE WHEN category='segments' THEN jsonb_build_array(candidate) ELSE '[]'::jsonb END));
    INSERT INTO tudagpx_library_assets(owner_id,collection,item_id,content_revision,content)
     VALUES(p_owner,category,candidate->>'id',coalesce((candidate->>'contentRevision')::bigint,0),tudagpx_asset_content(candidate))
     ON CONFLICT(owner_id,collection,item_id) DO UPDATE SET content_revision=excluded.content_revision,content=excluded.content;
    candidate:=tudagpx_catalog_item(candidate,category);
    IF p_patch THEN entry:=jsonb_set(entry,'{fields}',candidate); ELSE entry:=candidate; END IF;
   ELSE
    -- Cached catalog fields may be echoed unchanged, never turned into canonical geometry.
    IF changes ?| ARRAY['original','originalBase64'] OR
      (changes ? 'tracks' AND changes->'tracks' IS DISTINCT FROM old->'tracks') OR
      (changes ? 'points' AND changes->'points' IS DISTINCT FROM old->'points') OR
      (changes ? 'summary' AND changes->'summary' IS DISTINCT FROM old->'summary') OR
      (changes ? 'bounds' AND changes->'bounds' IS DISTINCT FROM old->'bounds') OR
      (changes ? 'contentStored' AND changes->'contentStored' IS DISTINCT FROM 'true'::jsonb) THEN
      RAISE EXCEPTION 'Cambiar contenido exige sobrescritura explícita.' USING ERRCODE='22023';
    END IF;
   END IF;
   entries:=entries||jsonb_build_array(entry);
  END LOOP;
  IF p_document ? category THEN transformed:=jsonb_set(transformed,ARRAY[category],entries); END IF;
 END LOOP;
 SELECT c.version INTO saved_version FROM tudagpx_commit_catalog(p_owner,p_version,transformed,p_patch,NULL,NULL) c;
 -- Delete exactly those assets whose confirmed removal passed the audited commit validation.
 FOREACH category IN ARRAY ARRAY['routes','segments'] LOOP
  DELETE FROM tudagpx_library_assets a WHERE a.owner_id=p_owner AND a.collection=category
   AND coalesce(p_document->'remove'->category,'[]'::jsonb) ? a.item_id;
 END LOOP;
 IF p_upload IS NOT NULL THEN DELETE FROM tudagpx_upload_parts WHERE owner_id=p_owner AND upload_id=p_upload; END IF;
 RETURN QUERY SELECT saved_version;
END $$;
COMMENT ON FUNCTION tudagpx_save_workspace(text,bigint,jsonb,boolean,text,integer) IS 'compact-library-v2: current-only per-item assets, catalog patches, SQL-only assembly and atomic commit';
