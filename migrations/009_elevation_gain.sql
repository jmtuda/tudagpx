-- Derived metrics only. Raw samples, original bytes and selected-only reads are unchanged.
CREATE OR REPLACE FUNCTION tudagpx_elevation_gain(tracks jsonb, threshold double precision DEFAULT 3)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE track jsonb; p jsonb; elevation double precision;
 initialized boolean := false; direction integer := 0;
 low double precision := 0; high double precision := 0; anchor double precision := 0; extreme double precision := 0;
 ascent double precision := 0; descent double precision := 0;
BEGIN
 IF threshold IS NULL OR threshold <= 0 OR threshold IN ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision) THEN
  RAISE EXCEPTION 'El umbral de desnivel debe ser positivo.' USING ERRCODE='22023';
 END IF;
 FOR track IN SELECT value FROM jsonb_array_elements(tracks) LOOP
  initialized := false; direction := 0;
  FOR p IN SELECT value FROM jsonb_array_elements(track) LOOP
   IF jsonb_typeof(p->'ele') IS DISTINCT FROM 'number' THEN
    IF direction=1 THEN ascent := ascent + (extreme-anchor); END IF;
    IF direction=-1 THEN descent := descent + (anchor-extreme); END IF;
    initialized := false; direction := 0;
    CONTINUE;
   END IF;
   elevation := (p->>'ele')::double precision;
   IF NOT initialized THEN
    initialized := true; low := elevation; high := elevation; anchor := elevation; extreme := elevation;
   ELSIF direction=0 THEN
    low := least(low,elevation); high := greatest(high,elevation);
    IF elevation-low >= threshold THEN direction := 1; anchor := low; extreme := elevation;
    ELSIF high-elevation >= threshold THEN direction := -1; anchor := high; extreme := elevation; END IF;
   ELSIF direction=1 THEN
    extreme := greatest(extreme,elevation);
    IF extreme-elevation >= threshold THEN
     ascent := ascent + (extreme-anchor); direction := -1; anchor := extreme; extreme := elevation;
    END IF;
   ELSE
    extreme := least(extreme,elevation);
    IF elevation-extreme >= threshold THEN
     descent := descent + (anchor-extreme); direction := 1; anchor := extreme; extreme := elevation;
    END IF;
   END IF;
  END LOOP;
  IF direction=1 THEN ascent := ascent + (extreme-anchor); END IF;
  IF direction=-1 THEN descent := descent + (anchor-extreme); END IF;
 END LOOP;
 RETURN jsonb_build_object('ascent',ascent,'descent',descent);
END $$;
CREATE OR REPLACE FUNCTION tudagpx_catalog_item(item jsonb, category text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE tracks jsonb; track jsonb; p jsonb; prev jsonb; previews jsonb := '[]';
 meters double precision := 0; uphill double precision := 0; downhill double precision := 0;
 missing integer := 0; r double precision := pi()/180; h double precision; gains jsonb;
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
   END IF;
   prev := p;
  END LOOP;
 END LOOP;
 gains := tudagpx_elevation_gain(tracks);
 uphill := (gains->>'ascent')::double precision; downhill := (gains->>'descent')::double precision;
 RETURN (item - ARRAY['original','originalBase64','tracks','points']) || jsonb_build_object(
  'contentStored',true, CASE WHEN category='routes' THEN 'tracks' ELSE 'points' END,
  CASE WHEN category='routes' THEN previews ELSE previews->0 END,
  'summary',jsonb_build_object('km',meters/1000,'ascent',floor(uphill+0.5),'descent',floor(downhill+0.5),'missing',missing,'elevationMethod','hysteresis-3m-v1'),
  'bounds',jsonb_build_object('north',north,'south',south,'east',east,'west',west));
END $$;
