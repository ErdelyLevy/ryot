$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$docker = Get-Command docker.exe -ErrorAction SilentlyContinue
if (-not $docker) {
    $docker = Join-Path $env:LOCALAPPDATA 'Programs/DockerDesktop/resources/bin/docker.exe'
    if (-not (Test-Path -LiteralPath $docker)) { throw 'Docker Desktop not found.' }
    $env:PATH = "$(Split-Path $docker);$env:PATH"
} else { $docker = $docker.Source }
& $docker buildx build --file (Join-Path $PSScriptRoot 'Dockerfile') --target checks --output 'type=cacheonly' $root
if ($LASTEXITCODE -ne 0) { throw 'Frontend checks failed.' }
Write-Host 'Frontend typecheck and lint completed.'
