$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$state = Join-Path $root 'tmp/player-snapshot'
$source = Join-Path $root 'tmp/local-ryot-copy/production.dump'
$envFile = Join-Path $state '.env'
$composeFile = Join-Path $PSScriptRoot 'compose.yaml'
if (-not (Test-Path -LiteralPath $source)) { throw 'Снимок production.dump не найден.' }
if (Test-Path -LiteralPath $state) { throw 'Каталог стенда уже существует; повторное восстановление остановлено, чтобы сохранить данные.' }
$existing = docker ps -aq --filter 'label=com.docker.compose.project=ryot-player-snapshot'
if ($LASTEXITCODE -ne 0) { throw 'Docker Desktop недоступен.' }
if ($existing) { throw 'Контейнеры стенда уже существуют; повторное восстановление остановлено.' }
$volumes = docker volume ls -q --filter 'label=com.docker.compose.project=ryot-player-snapshot'
if ($LASTEXITCODE -ne 0 -or $volumes) { throw 'Том стенда уже существует или Docker недоступен; восстановление остановлено.' }
New-Item -ItemType Directory -Path $state | Out-Null
function New-Secret {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    return -join ($bytes | ForEach-Object { $_.ToString('x2') })
}
$content = @(
    'POSTGRES_PASSWORD=' + (New-Secret)
    'SERVER_ADMIN_ACCESS_TOKEN=' + (New-Secret)
    'RYOT_PLAYER_INTERNAL_KEY=' + (New-Secret)
    'RYOT_PLAYER_LINK_KEY=' + (New-Secret)
)
[IO.File]::WriteAllLines($envFile, $content)
$compose = @('compose', '--env-file', $envFile, '-f', $composeFile)
docker @compose up -d --wait db
if ($LASTEXITCODE -ne 0) { throw 'Не удалось создать отдельную базу.' }
$container = docker @compose ps -q db
docker cp $source "${container}:/tmp/ryot-source.dump"
if ($LASTEXITCODE -ne 0) { throw 'Не удалось скопировать снимок в контейнер.' }
docker exec $container pg_restore --exit-on-error --no-owner --no-acl -U ryot -d ryot /tmp/ryot-source.dump
if ($LASTEXITCODE -ne 0) { throw 'Восстановление не завершено. База оставлена для диагностики; исходный снимок не изменён.' }
docker exec $container rm -f /tmp/ryot-source.dump
if ($LASTEXITCODE -ne 0) { throw 'База восстановлена, но временный файл внутри контейнера не удалён.' }
Write-Host 'Снимок восстановлен в отдельную базу. Приложение ещё не запущено.'
