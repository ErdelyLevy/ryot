$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$docker = Get-Command docker.exe -ErrorAction SilentlyContinue
if (-not $docker) {
    $docker = Join-Path $env:LOCALAPPDATA 'Programs/DockerDesktop/resources/bin/docker.exe'
    if (-not (Test-Path -LiteralPath $docker)) { throw 'Docker Desktop не найден.' }
    $env:PATH = "$(Split-Path $docker);$env:PATH"
} else { $docker = $docker.Source }
& $docker build --file (Join-Path $PSScriptRoot 'Dockerfile') --tag 'ryot-local:dev' $root
if ($LASTEXITCODE -ne 0) { throw 'Сборка не завершена; локальное приложение не изменено.' }
Write-Host 'Образ ryot-local:dev готов. Для обновления локального приложения выполните ci/local/deploy.ps1.'
