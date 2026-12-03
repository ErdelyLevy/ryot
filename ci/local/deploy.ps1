$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$compose = Join-Path $root 'tmp/local-ryot-copy/compose.yaml'
if (-not (Test-Path -LiteralPath $compose)) { throw 'Локальное окружение ryot-copy не найдено.' }
$docker = Get-Command docker.exe -ErrorAction SilentlyContinue
if (-not $docker) {
    $docker = Join-Path $env:LOCALAPPDATA 'Programs/DockerDesktop/resources/bin/docker.exe'
    if (-not (Test-Path -LiteralPath $docker)) { throw 'Docker Desktop не найден.' }
    $env:PATH = "$(Split-Path $docker);$env:PATH"
} else { $docker = $docker.Source }
& $docker image inspect 'ryot-local:dev' --format '{{.Id}}' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Сначала соберите образ: ci/local/build.ps1.' }
$db = (& $docker compose -f $compose ps --status running -q db).Trim()
if ($LASTEXITCODE -ne 0 -or -not $db) { throw 'Локальная база не запущена; развёртывание отменено.' }
$backup = Join-Path $root ("tmp/local-ryot-copy/pre-deploy-{0}.dump" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
$process = New-Object System.Diagnostics.Process
$process.StartInfo.FileName = $docker
$process.StartInfo.Arguments = "exec $db pg_dump --format=custom --no-owner --no-acl -U ryot -d ryot"
$process.StartInfo.UseShellExecute = $false
$process.StartInfo.RedirectStandardOutput = $true
$process.StartInfo.RedirectStandardError = $true
if (-not $process.Start()) { throw 'Не удалось запустить резервное копирование.' }
$acl = New-Object Security.AccessControl.FileSecurity
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule([Security.Principal.WindowsIdentity]::GetCurrent().User, 'FullControl', 'Allow')))
$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier('S-1-5-18')), 'FullControl', 'Allow')))
$file = [IO.File]::Create($backup, 4096, [IO.FileOptions]::None, $acl)
try { $process.StandardOutput.BaseStream.CopyTo($file) } finally { $file.Dispose() }
$errors = $process.StandardError.ReadToEnd()
$process.WaitForExit()
if ($process.ExitCode -ne 0) { throw "Резервная копия не создана; развёртывание отменено: $errors" }
Write-Host "Локальная резервная копия: $backup"
& $docker compose -f $compose -f (Join-Path $PSScriptRoot 'compose.override.yaml') up -d --no-deps ryot
if ($LASTEXITCODE -ne 0) { throw 'Не удалось обновить локальное приложение; проверьте docker compose ps и журнал.' }
$ready = $false
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    try {
        $response = Invoke-WebRequest -Uri 'http://localhost:8001/' -UseBasicParsing -TimeoutSec 3
        if ($response.StatusCode -eq 200) { $ready = $true; break }
    } catch { Start-Sleep -Seconds 2 }
}
if (-not $ready) { throw 'Приложение не ответило; проверьте локальный контейнер и используйте резервную копию при необходимости.' }
Write-Host 'Приложение отвечает. Откройте http://localhost:8001 и проверьте его работу.'
