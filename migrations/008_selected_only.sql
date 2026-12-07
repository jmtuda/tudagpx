-- Read-only catalog projection. Canonical assets and stored workspace are unchanged.
-- Keep legacy internal catalog geometry solely for 007 commit compatibility;
-- never transmit it or materialize reduced traces in the browser.
CREATE OR REPLACE FUNCTION tudagpx_catalog_document(doc jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT jsonb_set(jsonb_set(doc, '{routes}',
   coalesce((SELECT jsonb_agg(item - ARRAY['tracks','points'] ORDER BY ord)
     FROM jsonb_array_elements(doc->'routes') WITH ORDINALITY t(item,ord)), '[]'::jsonb)),
   '{segments}', coalesce((SELECT jsonb_agg(item - ARRAY['tracks','points'] ORDER BY ord)
     FROM jsonb_array_elements(doc->'segments') WITH ORDINALITY t(item,ord)), '[]'::jsonb))
$$;
