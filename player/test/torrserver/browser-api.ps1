param([switch]$AllowLoopback)
$ErrorActionPreference = 'Stop'
$name = 'ryot-torr-browser-' + [guid]::NewGuid().ToString('N').Substring(0, 10)
$file = Join-Path $PSScriptRoot ($name + '.json')
$prior = $env:RYOT_TORR_TEST_PORT
$priorPermission = $env:RYOT_TORR_ALLOW_LOOPBACK
try {
    [IO.File]::WriteAllText($file, '{"probe":"probe-pass"}', [Text.UTF8Encoding]::new($false))
    docker run -d --name $name -p 127.0.0.1::8090 -e TS_PORT=8090 -e TS_DONTKILL=1 -e TS_HTTPAUTH=1 ghcr.io/yourok/torrserver:MatriX.152 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'TorrServer start failed' }
    docker cp $file "${name}:/opt/ts/config/accs.db"
    if ($LASTEXITCODE -ne 0) { throw 'Fixture authentication setup failed' }
    docker restart $name | Out-Null
    $env:RYOT_TORR_TEST_PORT = (docker port $name 8090).Split(':')[-1].Trim()
    $ready = $false
    for ($i=0; $i -lt 30; $i++) {
        try { $null = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$env:RYOT_TORR_TEST_PORT/echo" -TimeoutSec 2; $ready = $true; break } catch { Start-Sleep -Seconds 1 }
    }
    if (!$ready) { throw 'TorrServer not ready' }
    $env:RYOT_TORR_ALLOW_LOOPBACK = if ($AllowLoopback) { '1' } else { '0' }
    node (Join-Path $PSScriptRoot 'browser-api.mjs') --disposable
    if ($LASTEXITCODE -ne 0) { throw 'Browser test failed' }
} finally {
    [Environment]::SetEnvironmentVariable('RYOT_TORR_TEST_PORT', $prior, 'Process')
    [Environment]::SetEnvironmentVariable('RYOT_TORR_ALLOW_LOOPBACK', $priorPermission, 'Process')
    docker rm -f $name 2>$null | Out-Null
    Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue
}
