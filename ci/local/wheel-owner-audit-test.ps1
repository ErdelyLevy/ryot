$ErrorActionPreference = 'Stop'
$container = 'ryot-wheel-dev-db-1'
$db = 'wheel_owner_audit_synthetic'
$created = $false
try {
    docker exec $container createdb -U ryot $db
    if ($LASTEXITCODE -ne 0) { throw 'Could not create isolated audit database' }
    $created = $true
    $fixture = @'
CREATE TABLE public."user" (id text PRIMARY KEY, oidc_issuer_id text);
CREATE TABLE public.won_presets (id uuid PRIMARY KEY, user_id text, collections text[], virtual_collection_ids text[]);
CREATE TABLE public.won_history (id uuid PRIMARY KEY, user_id text, preset_id uuid);
CREATE TABLE public.won_virtual_collections (id text PRIMARY KEY, user_id text);
INSERT INTO public."user" VALUES ('a','legacy-a'), ('b','a'), ('c','legacy-c');
INSERT INTO public.won_virtual_collections VALUES ('vc-c','legacy-c'), ('vc-unknown','unknown');
INSERT INTO public.won_presets VALUES
  ('00000000-0000-0000-0000-000000000001','legacy-c',ARRAY['collection'],ARRAY['vc-c','vc-unknown','missing']),
  ('00000000-0000-0000-0000-000000000002','legacy-c',ARRAY[]::text[],ARRAY[]::text[]),
  ('00000000-0000-0000-0000-000000000003','a',ARRAY['collection'],ARRAY['vc-c']);
INSERT INTO public.won_history VALUES
  ('00000000-0000-0000-0000-000000000004',NULL,'00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000005','legacy-a','00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000006','unknown',NULL);
'@
    $fixture | docker exec -i $container psql -U ryot -d $db -v ON_ERROR_STOP=1 -q
    if ($LASTEXITCODE -ne 0) { throw 'Could not prepare synthetic audit data' }
    $audit = Join-Path (Split-Path (Split-Path (Split-Path $PSScriptRoot))) 'Wheel of Next/db/audit/owner-mapping.sql'
    $output = Get-Content -Raw -Encoding utf8 -LiteralPath $audit | docker exec -i $container psql -U ryot -d $db -v ON_ERROR_STOP=1 -Atq
    if ($LASTEXITCODE -ne 0) { throw 'Audit query failed' }
    $report = ($output -join "`n") | ConvertFrom-Json
    if ($report.empty_presets -ne 1 -or $report.empty_presets_excluded_from_owner_rewrite -ne 1 -or
        $report.missing_virtual_collection_references -ne 1 -or $report.references_to_unresolved_virtual_collections -ne 1 -or $report.cross_account_alias_matches -ne 1 -or
        $report.null_owner_history_with_single_preset_candidate -ne 1 -or $report.history_preset_owner_mismatch -ne 1 -or
        $report.unresolved_presets_or_collections -ne 2) { throw 'Synthetic audit counts did not match expected values' }
    $ambiguous = @($report.records_by_owner_status | Where-Object { $_.kind -eq 'presets' -and $_.status -eq 'ambiguous' })
    if ($ambiguous.Count -ne 1 -or $ambiguous[0].rows -ne 1) { throw 'Ambiguous owner was not detected' }
    $conflict = @($report.records_by_owner_status | Where-Object { $_.kind -eq 'history' -and $_.status -eq 'account_alias_conflict' })
    if ($conflict.Count -ne 1 -or $conflict[0].rows -ne 1) { throw 'Cross-account alias collision was not quarantined' }
    if ($report.proposed_unambiguous_owner_updates.presets -ne 1 -or
        $report.proposed_unambiguous_owner_updates.history -ne 0 -or
        $report.proposed_unambiguous_owner_updates.virtual_collections -ne 1) { throw 'Proposed update counts are incorrect' }
    Write-Host 'Synthetic owner audit passed: aliases, collisions, unresolved owners, empty presets, and references.'
} finally {
    if ($created) { docker exec $container dropdb -U ryot $db }
}
