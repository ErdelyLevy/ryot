param(
    [switch]$Browser,
    [string]$BackendImage = 'ryot-player-concurrency-proof:local'
)
$ErrorActionPreference = 'Stop'
$envNames = @('RYOT_TEST_JACKETT_KEY', 'RYOT_TEST_JACKETT_URL', 'TORZNAB_URL', 'TORZNAB_API_KEY', 'RYOT_PROOF_TORZNAB_LIVE')
$priorEnv = @{}
foreach ($name in $envNames) { $priorEnv[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
$suffix = [guid]::NewGuid().ToString('N').Substring(0, 10)
$network = "ryot-jackett-test-$suffix"
$jackett = "ryot-jackett-test-$suffix"
$fixture = "ryot-jackett-fixture-$suffix"
$dir = $PSScriptRoot
function Invoke-Docker([string[]]$argsList) {
    $result = & docker @argsList
    if ($LASTEXITCODE -ne 0) { throw "Docker command failed: $($argsList[0])" }
    return $result
}
try {
    Invoke-Docker -argsList @('network', 'create', '--internal', $network) | Out-Null
    $fixtureArgs = @('run', '-d', '--name', $fixture, '--network', $network, '--network-alias', 'ryot-jackett-fixture', '--mount', "type=bind,source=$dir\fixture.mjs,target=/fixture.mjs,readonly")
    if ($env:RYOT_FIXTURE_MAGNET_HASH) { $fixtureArgs += @('-e', "RYOT_FIXTURE_MAGNET_HASH=$env:RYOT_FIXTURE_MAGNET_HASH") }
    $fixtureArgs += @('node:24.22.1-bookworm-slim', 'node', '/fixture.mjs')
    Invoke-Docker -argsList $fixtureArgs | Out-Null
    Invoke-Docker -argsList @('run', '-d', '--name', $jackett, '-p', '127.0.0.1::9117', 'lscr.io/linuxserver/jackett:latest') | Out-Null
    Invoke-Docker -argsList @('network', 'connect', $network, $jackett) | Out-Null
    Invoke-Docker -argsList @('cp', "$dir\fixture.yml", "${jackett}:/app/Jackett/Definitions/ryotfixture.yml") | Out-Null
    Invoke-Docker -argsList @('restart', $jackett) | Out-Null
    $port = (Invoke-Docker -argsList @('port', $jackett, '9117')).Split(':')[-1]
    $base = "http://127.0.0.1:$port"
    $ready = $false
    for ($i = 0; $i -lt 60; $i++) {
        try { $null = Invoke-WebRequest -UseBasicParsing -Uri "$base/" -TimeoutSec 2 -SessionVariable session; $ready = $true; break } catch { Start-Sleep -Seconds 1 }
    }
    if (-not $ready) { throw 'Jackett did not become ready' }
    $config = Invoke-RestMethod -Uri "$base/api/v2.0/indexers/ryotfixture/config" -WebSession $session
    $null = Invoke-RestMethod -Method Post -Uri "$base/api/v2.0/indexers/ryotfixture/config" -WebSession $session -ContentType 'application/json' -Body (ConvertTo-Json -InputObject @($config) -Depth 10)
    $serverConfig = (Invoke-Docker -argsList @('exec', $jackett, 'cat', '/config/Jackett/ServerConfig.json') | Out-String) | ConvertFrom-Json
    $env:RYOT_TEST_JACKETT_KEY = $serverConfig.APIKey
    $env:RYOT_TEST_JACKETT_URL = "$base/api/v2.0/indexers/ryotfixture/results/torznab/api"
    & node "$dir\verify.mjs"
    if ($LASTEXITCODE -ne 0) { throw 'Torznab verification failed' }
    if ($Browser) {
        $env:TORZNAB_URL = "http://host.docker.internal:$port/api/v2.0/indexers/ryotfixture/results/torznab/api"
        $env:TORZNAB_API_KEY = $serverConfig.APIKey
        if ($env:RYOT_PROOF_FULL_LOCAL -ne '1') { $env:RYOT_PROOF_TORZNAB_LIVE = '1' }
        & "$dir\..\jellyfin\run.ps1" -Browser -BackendImage $BackendImage
        if ($LASTEXITCODE -ne 0) { throw 'Browser integration failed' }
    }
} finally {
    foreach ($name in $envNames) { [Environment]::SetEnvironmentVariable($name, $priorEnv[$name], 'Process') }
    & docker rm -f $fixture $jackett 2>$null | Out-Null
    & docker network rm $network 2>$null | Out-Null
}
