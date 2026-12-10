param(
    [Parameter(Mandatory = $true)][string]$BackupPath,
    [string]$OidcSource = ''
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$wheelRoot = Join-Path (Split-Path $root) 'Wheel of Next'
$stateDir = Join-Path $root 'tmp/wheel-oidc-copy'
$composeFile = Join-Path $PSScriptRoot 'compose.oidc-copy.yaml'
$project = 'ryot-oidc-copy'
if (-not $OidcSource) { $OidcSource = Join-Path $root 'tmp/local-ryot-copy/integrations.env' }
if (Test-Path -LiteralPath $stateDir) { throw 'Copy state directory already exists; refusing to overwrite it.' }
if (-not (Test-Path -LiteralPath $BackupPath)) { throw 'Backup archive does not exist.' }
if (-not (Test-Path -LiteralPath $OidcSource)) { throw 'Existing local OIDC settings were not found.' }
$oldContainers = @(docker ps -aq --filter "label=com.docker.compose.project=$project")
if ($LASTEXITCODE -ne 0 -or $oldContainers.Count -gt 0) { throw 'Compose project already exists or Docker is unavailable.' }
if (Get-NetTCPConnection -LocalPort 8001 -State Listen -ErrorAction SilentlyContinue) { throw 'Local port 8001 is already in use.' }
$oidcLines = @(Get-Content -LiteralPath $OidcSource | Where-Object { $_ -match '^\s*SERVER_OIDC_(ISSUER_URL|CLIENT_ID|CLIENT_SECRET)=' })
$required = @('SERVER_OIDC_ISSUER_URL', 'SERVER_OIDC_CLIENT_ID', 'SERVER_OIDC_CLIENT_SECRET')
foreach ($key in $required) {
    if (@($oidcLines | Where-Object { $_ -match "^\s*$key=" }).Count -ne 1) { throw "Missing or duplicate OIDC setting: $key" }
    $value = (($oidcLines | Where-Object { $_ -match "^\s*$key=" }) -split '=', 2)[1].Trim().Trim('"', "'")
    if (-not $value) { throw "Empty OIDC setting: $key" }
}
$issuer = (($oidcLines | Where-Object { $_ -match '^\s*SERVER_OIDC_ISSUER_URL=' }) -split '=', 2)[1].Trim().Trim('"', "'")
if ($issuer.TrimEnd('/') -ne 'https://accounts.google.com') { throw 'Expected Google OIDC issuer.' }
$directoryAcl = New-Object Security.AccessControl.DirectorySecurity
$directoryAcl.SetAccessRuleProtection($true, $false)
$users = @([Security.Principal.WindowsIdentity]::GetCurrent().User, (New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))
foreach ($principal in $users) {
    $directoryAcl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($principal, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
}
New-Item -ItemType Directory -Path $stateDir | Out-Null
Set-Acl -LiteralPath $stateDir -AclObject $directoryAcl
$oidcFile = Join-Path $stateDir 'oidc.env'
$envFile = Join-Path $stateDir '.env'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[IO.File]::WriteAllText($oidcFile, (($oidcLines -join "`n") + "`n"), $utf8)
$dbPassword = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
$adminToken = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
$oidcPath = $oidcFile.Replace('\', '/')
[IO.File]::WriteAllText($envFile, "COPY_DB_PASSWORD=$dbPassword`nCOPY_ADMIN_TOKEN=$adminToken`nCOPY_OIDC_ENV=$oidcPath`n", $utf8)
$compose = @('compose', '--env-file', $envFile, '-p', $project, '-f', $composeFile)
docker image inspect ryot-wheel-dev:local --format '{{.Id}}' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Local Ryot image is missing.' }
docker build --tag wheel-oidc-copy:local $wheelRoot
if ($LASTEXITCODE -ne 0) { throw 'Wheel image build failed.' }
docker @compose up -d db google-proxy
if ($LASTEXITCODE -ne 0) { throw 'Could not start isolated database and Google proxy.' }
$dbContainer = (docker @compose ps -q db).Trim()
if ($LASTEXITCODE -ne 0 -or -not $dbContainer) { throw 'Could not find copy database container.' }
$ready = $false
for ($attempt = 0; $attempt -lt 40; $attempt++) {
    docker exec $dbContainer pg_isready -U wheelcopy -d ryot 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Seconds 1
}
if (-not $ready) { throw 'Copy database did not become ready.' }
docker cp $BackupPath "${dbContainer}:/tmp/restore.dump"
if ($LASTEXITCODE -ne 0) { throw 'Could not copy backup into isolated database container.' }
docker exec $dbContainer pg_restore --exit-on-error --no-owner --no-acl -U wheelcopy -d ryot /tmp/restore.dump
if ($LASTEXITCODE -ne 0) { throw 'Backup restore failed; original archive remains untouched.' }
docker exec $dbContainer rm /tmp/restore.dump
if ($LASTEXITCODE -ne 0) { throw 'Backup restored, but temporary container archive could not be removed.' }
docker @compose up -d ryot wheel
if ($LASTEXITCODE -ne 0) { throw 'Restored copy could not be started.' }
Write-Host 'Local copy started at http://localhost:8001. Verify health and migrations before use.'
