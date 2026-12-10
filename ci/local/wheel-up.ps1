$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$wheel = Join-Path (Split-Path $root) 'Wheel of Next'
if (-not (Test-Path -LiteralPath (Join-Path $wheel 'Dockerfile'))) {
    throw 'The Wheel of Next repository must be next to the Ryot repository.'
}
$docker = Get-Command docker.exe -ErrorAction SilentlyContinue
if (-not $docker) { throw 'Docker was not found. Start Docker Desktop and check PATH.' }
$devDir = Join-Path $root 'tmp/wheel-integration'
New-Item -ItemType Directory -Force -Path $devDir | Out-Null
$compose = Join-Path $devDir 'compose.yaml'
$envFile = Join-Path $devDir '.env'
$integrations = Join-Path $devDir 'integrations.env'
if (-not (Test-Path -LiteralPath $compose)) {
    $template = Get-Content -Raw -Encoding utf8 -LiteralPath (Join-Path $PSScriptRoot 'compose.example.yaml')
    $template = $template.Replace('127.0.0.1:8001:8000', '127.0.0.1:8002:8000').Replace('http://localhost:8001', 'http://localhost:8002')
    Set-Content -Encoding utf8 -LiteralPath $compose -Value $template
}
if (-not (Test-Path -LiteralPath $envFile)) {
    $dbPassword = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
    $adminToken = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
    @("POSTGRES_PASSWORD=$dbPassword", "SERVER_ADMIN_ACCESS_TOKEN=$adminToken") | Set-Content -Encoding utf8 -LiteralPath $envFile
}
if (-not (Test-Path -LiteralPath $integrations)) {
    New-Item -ItemType File -Path $integrations | Out-Null
}
& $docker.Source build --file (Join-Path $PSScriptRoot 'Dockerfile') --tag 'ryot-wheel-dev:local' $root
if ($LASTEXITCODE -ne 0) { throw 'The Ryot image build failed.' }
& $docker.Source compose -p ryot-wheel-dev -f $compose -f (Join-Path $PSScriptRoot 'compose.wheel.yaml') up -d --build
if ($LASTEXITCODE -ne 0) { throw 'The local environment could not be started.' }
Write-Host 'Local environment: http://localhost:8002. Check container status and Wheel logs.'
