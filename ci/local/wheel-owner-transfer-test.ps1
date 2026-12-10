$ErrorActionPreference = 'Stop'
$container = 'ryot-wheel-dev-db-1'
$database = 'wheel_owner_transfer_synthetic'
$created = $false
try {
    docker exec $container createdb -U ryot $database
    if ($LASTEXITCODE -ne 0) { throw 'Could not create isolated transfer database' }
    $created = $true
    docker exec $container sh -c 'set -e; pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --schema-only --no-owner --no-privileges | psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d wheel_owner_transfer_synthetic > /dev/null'
    if ($LASTEXITCODE -ne 0) { throw 'Could not copy local schema' }
    $fixture = @'
INSERT INTO public."user" (id, name, lot, preferences, oidc_issuer_id) VALUES
  ('owner-a','synthetic-a','USER','{}','oidc-a'),
  ('owner-b','synthetic-b','USER','{}','owner-a'),
  ('owner-c','synthetic-c','USER','{}','oidc-c');
INSERT INTO public.won_virtual_collections (id,user_id,name,media,poster,source_label,source_url,updated_at) VALUES
  ('vc-c','oidc-c','synthetic vc','movie','poster','source','https://example.invalid','2001-01-01T00:00:00Z'),
  ('vc-unknown','unknown','unmapped vc','movie',NULL,NULL,NULL,'2002-01-01T00:00:00Z');
INSERT INTO public.won_presets (id,user_id,name,media_types,collections,virtual_collection_ids,weights,updated_at) VALUES
  ('00000000-0000-0000-0000-000000000001','oidc-c','synthetic preset',ARRAY['movie'],ARRAY['collection'],ARRAY['vc-c'], '{"collection":3}'::jsonb,'2001-01-01T00:00:00Z'),
  ('00000000-0000-0000-0000-000000000002','owner-a','conflicted preset',ARRAY['movie'],ARRAY['collection'],ARRAY[]::text[], '{}'::jsonb,'2002-01-01T00:00:00Z');
ALTER TABLE public.won_presets DROP CONSTRAINT wheel_presets_collections_not_empty;
ALTER TABLE public.won_presets ADD CONSTRAINT wheel_presets_collections_not_empty CHECK (array_length(collections, 1) >= 1);
INSERT INTO public.won_presets (id,user_id,name,media_types,collections,virtual_collection_ids,weights,updated_at) VALUES
  ('00000000-0000-0000-0000-000000000003','oidc-c','empty preset',ARRAY['movie'],ARRAY[]::text[],ARRAY[]::text[], '{}'::jsonb,'2003-01-01T00:00:00Z');
ALTER TABLE public.won_presets DROP CONSTRAINT wheel_presets_collections_not_empty;
ALTER TABLE public.won_presets ADD CONSTRAINT wheel_presets_collections_not_empty
  CHECK (coalesce(cardinality(collections),0)+coalesce(cardinality(virtual_collection_ids),0)>0) NOT VALID;
INSERT INTO public.won_history (id,user_id,preset_id,preset_name,winner,wheel_items,weights) VALUES
  ('00000000-0000-0000-0000-000000000004',NULL,'00000000-0000-0000-0000-000000000001','synthetic preset','{"title":"keep"}','[{"title":"snapshot"}]','{"x":4}'),
  ('00000000-0000-0000-0000-000000000005','oidc-c','00000000-0000-0000-0000-000000000001','synthetic preset','{"title":"winner"}','[]','{}'),
  ('00000000-0000-0000-0000-000000000006','unknown',NULL,'unmapped','{}','[]','{}'),
  ('00000000-0000-0000-0000-000000000007','oidc-a','00000000-0000-0000-0000-000000000002','conflicted','{}','[]','{}');
'@
    $fixture | docker exec -i $container psql -U ryot -d $database -v ON_ERROR_STOP=1 -q
    if ($LASTEXITCODE -ne 0) { throw 'Could not prepare transfer fixture' }
    $checksumSql = @'
SELECT md5(coalesce(string_agg(to_jsonb(x)::text, ',' ORDER BY x.id),'')) FROM public.won_presets x
UNION ALL SELECT md5(coalesce(string_agg(to_jsonb(x)::text, ',' ORDER BY x.id),'')) FROM public.won_history x
UNION ALL SELECT md5(coalesce(string_agg(to_jsonb(x)::text, ',' ORDER BY x.id),'')) FROM public.won_virtual_collections x;
'@
    $before = $checksumSql | docker exec -i $container psql -U ryot -d $database -v ON_ERROR_STOP=1 -Atq
    if ($LASTEXITCODE -ne 0) { throw 'Could not read initial synthetic checksums' }
    $trial = Join-Path (Split-Path (Split-Path (Split-Path $PSScriptRoot))) 'Wheel of Next/db/audit/owner-transfer-trial.sql'
    Get-Content -Raw -Encoding utf8 -LiteralPath $trial | docker exec -i $container psql -U ryot -d $database -v ON_ERROR_STOP=1
    if ($LASTEXITCODE -ne 0) { throw 'Transfer trial failed' }
    $after = $checksumSql | docker exec -i $container psql -U ryot -d $database -v ON_ERROR_STOP=1 -Atq
    if ($LASTEXITCODE -ne 0 -or ($before -join ',') -ne ($after -join ',')) { throw 'Trial rollback did not preserve synthetic records' }
    Write-Host 'Transfer trial rolled back and preserved all synthetic rows.'
} finally {
    if ($created) { docker exec $container dropdb -U ryot $database }
}
