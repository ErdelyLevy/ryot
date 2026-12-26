$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
docker build --file (Join-Path $root 'ci/local/Dockerfile') --tag ryot-player-local:dev $root
if ($LASTEXITCODE -ne 0) { throw 'Сборка Ryot не удалась; запущенные контейнеры не изменены.' }
Write-Host 'Образ готов. Запустите player/local/start.ps1.'
