$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'check.ps1')
& (Join-Path $PSScriptRoot 'build.ps1')
& (Join-Path $PSScriptRoot 'deploy.ps1')
