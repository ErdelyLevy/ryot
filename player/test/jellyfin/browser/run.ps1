param(
    [Parameter(Mandatory = $true)][string]$BackendImage,
    [Parameter(Mandatory = $true)][string]$TestRoot,
    [Parameter(Mandatory = $true)][string]$Project,
    [Parameter(Mandatory = $true)][string]$PlayerProject
)

$ErrorActionPreference = 'Stop'
$composeFile = Join-Path $PSScriptRoot 'compose.yaml'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..\..')).Path
$frontend = Join-Path $repo 'apps\frontend'
$frontendProcess = $null
$started = $false
$names = @('RYOT_PROOF_BACKEND_IMAGE', 'RYOT_PROOF_DISABLE_JOBS', 'PORT', 'HOST', 'API_URL', 'RYOT_PLAYER_SERVICE_URL', 'RYOT_PLAYER_INTERNAL_KEY', 'RYOT_PLAYER_FIXTURE_DIR', 'RYOT_PROOF_FRONTEND_URL', 'RYOT_PROOF_GRAPHQL_URL', 'RYOT_PROOF_JELLYFIN_PROJECT')
$saved = @{}
foreach ($name in $names) { $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }

function Invoke-RyotCompose {
    param([string[]]$Arguments)
    & docker compose --project-name $Project -f $composeFile @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Disposable Ryot Compose failed: $($Arguments -join ' ')" }
}

try {
    if (-not (Test-Path -LiteralPath (Join-Path $frontend 'build\server\index.js'))) {
        throw 'Build the current frontend before the browser check.'
    }
    foreach ($port in @(11303, 19480)) {
        $client = [System.Net.Sockets.TcpClient]::new()
        try {
            $connected = $client.BeginConnect('127.0.0.1', $port, $null, $null)
            if ($connected.AsyncWaitHandle.WaitOne(500) -and $client.Connected) { throw "Test port $port is already in use." }
        } finally { $client.Dispose() }
    }
    & docker image inspect $BackendImage --format '{{.Id}}' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Disposable backend image not found: $BackendImage" }
    $env:RYOT_PROOF_BACKEND_IMAGE = $BackendImage
    $env:RYOT_PROOF_DISABLE_JOBS = 'true'
    $started = $true
    Invoke-RyotCompose -Arguments @('up', '-d', 'db', 'app', 'proxy')
    $ready = $false
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        $tableReady = & docker compose --project-name $Project -f $composeFile exec -T db psql -U test-user -d test-db -At -c "SELECT to_regclass('public.exercise') IS NOT NULL"
        if ($LASTEXITCODE -eq 0 -and $tableReady -eq 't') { $ready = $true; break }
        Start-Sleep -Seconds 1
    }
    if (-not $ready) { throw 'Disposable Ryot database migrations did not finish.' }
    $sql = "INSERT INTO exercise (id,name,lot,level,source,muscles,assets) VALUES ('proof-fixture','Synthetic proof exercise','reps','beginner','github','{}','{}') ON CONFLICT DO NOTHING;"
    $sql | & docker compose --project-name $Project -f $composeFile exec -T db psql -U test-user -d test-db -v ON_ERROR_STOP=1
    if ($LASTEXITCODE -ne 0) { throw 'Could not seed the disposable database.' }
    $env:RYOT_PROOF_DISABLE_JOBS = 'false'
    Invoke-RyotCompose -Arguments @('up', '-d', '--no-deps', 'app')
    $ready = $false
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        try {
            $reply = Invoke-RestMethod -Uri 'http://127.0.0.1:11303/backend/graphql' -Method Post -ContentType 'application/json' -Body '{"query":"{__typename}"}' -TimeoutSec 2
            if ($reply.data.__typename) { $ready = $true; break }
        } catch { }
        Start-Sleep -Seconds 1
    }
    if (-not $ready) { throw 'Disposable Ryot backend did not become ready.' }
    $env:PORT = '19480'
    $env:HOST = '127.0.0.1'
    $env:API_URL = 'http://127.0.0.1:11303/backend'
    $env:RYOT_PLAYER_SERVICE_URL = 'http://127.0.0.1:19338'
    $env:RYOT_PLAYER_INTERNAL_KEY = 'local-jellyfin-proof-internal-key-9271'
    $env:RYOT_PLAYER_FIXTURE_DIR = $null
    $env:RYOT_PROOF_FRONTEND_URL = 'http://127.0.0.1:19480'
    $env:RYOT_PROOF_GRAPHQL_URL = 'http://127.0.0.1:11303/backend/graphql'
    $env:RYOT_PROOF_JELLYFIN_PROJECT = $PlayerProject
    $frontendProcess = Start-Process -FilePath 'node' -ArgumentList 'server.mjs' -WorkingDirectory $frontend -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $TestRoot 'frontend.log') -RedirectStandardError (Join-Path $TestRoot 'frontend-error.log')
    $ready = $false
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        if ($frontendProcess.HasExited) { throw 'Disposable frontend exited during startup.' }
        try {
            $response = Invoke-WebRequest -Uri 'http://127.0.0.1:19480/' -UseBasicParsing -TimeoutSec 2
            if ($response.StatusCode -eq 200) { $ready = $true; break }
        } catch { }
        Start-Sleep -Seconds 1
    }
    if (-not $ready) { throw 'Disposable frontend did not become ready.' }
    $scenarios = @('movie.mjs', 'show.mjs', 'devices.mjs', 'versions.mjs', 'recovery.mjs', 'renewal.mjs', 'torznab.mjs', 'local-torrserver.mjs')
    if ($env:RYOT_PROOF_TORZNAB_ONLY -eq '1') { $scenarios = @('torznab.mjs') }
    if ($env:RYOT_PROOF_TORZNAB_LIVE -eq '1') { $scenarios = @('torznab.mjs', 'torznab-live.mjs') }
    if ($env:RYOT_PROOF_LOCAL_TORRSERVER_ONLY -eq '1') { $scenarios = @('local-torrserver.mjs') }
    if ($env:RYOT_PROOF_FULL_LOCAL -eq '1') { $scenarios = @('torrent-full.mjs') }
    if ($env:RYOT_PROOF_RENEWAL_ONLY -eq '1') { $scenarios = @('renewal.mjs') }
    if ($env:RYOT_PROOF_MOVIE_ONLY -eq '1') { $scenarios = @('movie.mjs') }
    if ($env:RYOT_PROOF_AUDIO_ONLY -eq '1') { $scenarios = @('audio-switch.mjs') }
    foreach ($scenario in $scenarios) {
        & node (Join-Path $PSScriptRoot $scenario) --disposable
        if ($LASTEXITCODE -ne 0) { throw "Browser scenario failed: $scenario" }
    }
    Write-Host 'PASS disposable Ryot browser acceptance'
} finally {
    if ($frontendProcess -and -not $frontendProcess.HasExited) {
        Stop-Process -Id $frontendProcess.Id -Force -ErrorAction SilentlyContinue
    }
    if ($started) {
        & docker compose --project-name $Project -f $composeFile down --volumes --remove-orphans
        if ($LASTEXITCODE -ne 0) { Write-Warning "Could not fully remove disposable Ryot project $Project" }
    }
    foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process') }
}
