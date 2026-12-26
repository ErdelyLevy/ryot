$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$state = Join-Path $root 'tmp/local-player'
$envFile = Join-Path $state '.env'
$composeFile = Join-Path $PSScriptRoot 'compose.yaml'
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw 'Docker не найден. Запустите Docker Desktop и проверьте PATH.' }
docker info --format '{{.ServerVersion}}' 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Docker Desktop недоступен.' }
New-Item -ItemType Directory -Force -Path $state | Out-Null
function New-Secret {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    return -join ($bytes | ForEach-Object { $_.ToString('x2') })
}
if (-not (Test-Path -LiteralPath $envFile)) {
    $content = @(
        'POSTGRES_PASSWORD=' + (New-Secret)
        'SERVER_ADMIN_ACCESS_TOKEN=' + (New-Secret)
        'RYOT_PLAYER_INTERNAL_KEY=' + (New-Secret)
        'RYOT_PLAYER_LINK_KEY=' + (New-Secret)
        'TORZNAB_API_KEY=initializing'
        'JELLYFIN_URL='
    )
    [System.IO.File]::WriteAllLines($envFile, $content)
}
$compose = @('compose', '--env-file', $envFile, '-f', $composeFile)
docker @compose up -d jackett
if ($LASTEXITCODE -ne 0) { throw 'Не удалось запустить Jackett.' }
$jackettId = docker @compose ps -q jackett
$apiKey = $null
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    $json = docker exec $jackettId sh -c 'cat /config/Jackett/ServerConfig.json 2>/dev/null' 2>$null
    if ($LASTEXITCODE -eq 0 -and $json) {
        try { $apiKey = ($json | ConvertFrom-Json).APIKey } catch { }
        if ($apiKey -match '^[a-zA-Z0-9]+$') { break }
    }
    Start-Sleep -Seconds 2
}
if (-not $apiKey) { throw 'Jackett не создал ключ API. Проверьте docker compose logs jackett и запустите скрипт повторно.' }
$lines = [System.IO.File]::ReadAllLines($envFile)
if (@($lines | Where-Object { $_ -match '^TORZNAB_API_KEY=' }).Count -ne 1) { throw 'В локальном .env должен быть ровно один TORZNAB_API_KEY.' }
$lines = @($lines | ForEach-Object { if ($_ -match '^TORZNAB_API_KEY=') { 'TORZNAB_API_KEY=' + $apiKey } else { $_ } })
[System.IO.File]::WriteAllLines($envFile, [string[]]$lines)
$imageId = docker image ls --quiet ryot-player-local:dev
if (-not $imageId) { throw 'Образ Ryot ещё не собран. Выполните player/local/build.ps1 и запустите этот скрипт снова.' }
docker @compose up -d --build
if ($LASTEXITCODE -ne 0) { throw 'Не удалось запустить локальный стенд.' }
$ready = $false
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    try {
        $null = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:18001/' -TimeoutSec 2
        $ready = $true
        break
    } catch { Start-Sleep -Seconds 2 }
}
if (-not $ready) { throw 'Контейнеры запущены, но Ryot пока не отвечает. Проверьте docker compose logs ryot.' }
Write-Host 'Ryot: http://localhost:18001'
Write-Host 'Jackett: http://localhost:19117'
Write-Host 'Данные и настройки сохраняются при остановке контейнеров.'
