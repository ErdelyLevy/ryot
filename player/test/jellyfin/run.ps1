param(
    [switch]$Browser,
    [string]$BackendImage
)

$ErrorActionPreference = 'Stop'

# Only disposable accounts, media, and volumes are used by this test.
$testRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('ryot-player-jellyfin-' + [guid]::NewGuid().ToString('N'))
$project = 'ryot-player-test-' + [guid]::NewGuid().ToString('N').Substring(0, 12)
$composeFile = Join-Path $PSScriptRoot 'compose.yaml'
$serviceDir = (Resolve-Path (Join-Path $PSScriptRoot '..\..\service')).Path
$previousLibrary = $env:RYOT_PROOF_LIBRARY_DIR
$previousService = $env:RYOT_PROOF_SERVICE_DIR
$started = $false

function Invoke-Compose {
    param([string[]]$Arguments)
    & docker compose --project-name $project -f $composeFile @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Docker Compose failed: $($Arguments -join ' ')" }
}

try {
    if ($Browser -and -not $BackendImage) { throw 'Specify -BackendImage for the disposable browser test.' }
    foreach ($command in @('docker', 'node', 'ffmpeg')) {
        if (-not (Get-Command $command -ErrorAction SilentlyContinue)) { throw "Missing prerequisite: $command" }
    }
    $library = Join-Path $testRoot 'library'
    $movieA = Join-Path $library 'a\Ryot Proof Alpha (2001)'
    $movieB = Join-Path $library 'b\Ryot Proof Beta (2002)'
    $unsupported = Join-Path $library 'a\Ryot Proof Unsupported (2003)'
    $versions = Join-Path $library 'a\Ryot Proof Variants (2004)'
    $season = Join-Path $library 'shows\Ryot Proof Series\Season 01'
    foreach ($directory in @($movieA, $movieB, $unsupported, $versions, $season)) {
        New-Item -ItemType Directory -Force -Path $directory | Out-Null
    }
    $video = Join-Path $testRoot 'fixture.mp4'
    & ffmpeg -hide_banner -loglevel error -y -f lavfi -i 'testsrc2=size=320x180:rate=24' -f lavfi -i 'sine=frequency=440:sample_rate=44100' -t 12 -c:v libx264 -pix_fmt yuv420p -c:a aac -movflags +faststart $video
    if ($LASTEXITCODE -ne 0) { throw 'Could not generate test video; FFmpeg with libx264 and AAC is required.' }
    foreach ($destination in @(
        (Join-Path $movieA 'Ryot Proof Alpha (2001).mp4'),
        (Join-Path $movieB 'Ryot Proof Beta (2002).mp4'),
        (Join-Path $season 'Ryot Proof Series S01E04.mp4'),
        (Join-Path $season 'Ryot Proof Series S01E05.mp4')
    )) { Copy-Item -LiteralPath $video -Destination $destination }
    $subtitlePath = Join-Path $movieA 'Ryot Proof Alpha (2001).en.srt'
    [System.IO.File]::WriteAllText($subtitlePath, "1`r`n00:00:00,000 --> 00:00:02,000`r`nSynthetic subtitle`r`n", [System.Text.UTF8Encoding]::new($false))
    $embeddedPath = Join-Path $testRoot 'embedded.srt'
    [System.IO.File]::WriteAllText($embeddedPath, "1`r`n00:00:00,000 --> 00:00:02,000`r`nSynthetic embedded subtitle`r`n", [System.Text.UTF8Encoding]::new($false))
    & ffmpeg -hide_banner -loglevel error -y -i $video -i $embeddedPath -c:v copy -c:a copy -c:s mov_text -metadata:s:s:0 language=eng -movflags +faststart (Join-Path $movieA 'Ryot Proof Alpha (2001).mp4')
    if ($LASTEXITCODE -ne 0) { throw 'Could not generate the embedded subtitle fixture.' }
    if ($env:RYOT_PROOF_AUDIO_ONLY -eq '1') {
        $audioMovie = Join-Path $library 'a\Ryot Proof Audio (2005)'
        New-Item -ItemType Directory -Force -Path $audioMovie | Out-Null
        & ffmpeg -hide_banner -loglevel error -y -f lavfi -i 'testsrc2=size=320x180:rate=24' -f lavfi -i 'sine=frequency=440:sample_rate=44100' -f lavfi -i 'sine=frequency=880:sample_rate=44100' -map 0:v -map 1:a -map 2:a -t 24 -c:v libx264 -g 48 -pix_fmt yuv420p -c:a aac -metadata:s:a:0 language=eng -metadata:s:a:1 language=jpn -movflags +faststart (Join-Path $audioMovie 'Ryot Proof Audio (2005).mp4')
        if ($LASTEXITCODE -ne 0) { throw 'Could not generate two-track audio fixture.' }
    }
    & ffmpeg -hide_banner -loglevel error -y -i $video -c copy (Join-Path $unsupported 'Ryot Proof Unsupported (2003).mkv')
    if ($LASTEXITCODE -ne 0) { throw 'Could not generate the unsupported-container fixture.' }
    Copy-Item -LiteralPath $video -Destination (Join-Path $versions 'Ryot Proof Variants (2004) - 720p.mp4')
    Copy-Item -LiteralPath (Join-Path $unsupported 'Ryot Proof Unsupported (2003).mkv') -Destination (Join-Path $versions 'Ryot Proof Variants (2004) - 1080p.mkv')
    $env:RYOT_PROOF_LIBRARY_DIR = $library
    $env:RYOT_PROOF_SERVICE_DIR = $serviceDir
    $started = $true
    Invoke-Compose -Arguments @('up', '-d', '--build')
    & node (Join-Path $PSScriptRoot 'probe.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Jellyfin integration probe failed.' }
    Invoke-Compose -Arguments @('restart', 'player')
    & node (Join-Path $PSScriptRoot 'probe.mjs') 'check'
    if ($LASTEXITCODE -ne 0) { throw 'Jellyfin persistence probe failed.' }
    if ($Browser) {
        & (Join-Path $PSScriptRoot 'browser\run.ps1') -BackendImage $BackendImage -TestRoot $testRoot -Project ($project + '-ryot') -PlayerProject $project
    }
    Write-Host 'PASS isolated Jellyfin and Player acceptance including Player restart'
} finally {
    if ($started) {
        & docker compose --project-name $project -f $composeFile down --volumes --remove-orphans --rmi local
        if ($LASTEXITCODE -ne 0) { Write-Warning "Could not fully remove disposable Compose project $project" }
    }
    $env:RYOT_PROOF_LIBRARY_DIR = $previousLibrary
    $env:RYOT_PROOF_SERVICE_DIR = $previousService
    if (Test-Path -LiteralPath $testRoot) {
        $resolvedRoot = (Resolve-Path -LiteralPath $testRoot).Path
        $expectedRoot = [System.IO.Path]::GetFullPath($testRoot).TrimEnd('\')
        $tempRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath()).TrimEnd('\') + '\'
        if ($resolvedRoot -ne $expectedRoot -or -not $resolvedRoot.StartsWith($tempRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "Refusing to remove unexpected temporary path: $resolvedRoot"
        }
        Remove-Item -LiteralPath $resolvedRoot -Recurse -Force
    }
}
