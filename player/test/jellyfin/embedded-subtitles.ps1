$ErrorActionPreference = 'Stop'
$testRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('ryot-subtitle-proof-' + [guid]::NewGuid().ToString('N'))
$container = 'ryot-subtitle-proof-' + [guid]::NewGuid().ToString('N').Substring(0, 12)
$previousUrl = $env:RYOT_SUBTITLE_PROOF_URL
$previousData = $env:RYOT_SUBTITLE_PROOF_DATA
try {
    $movie = Join-Path $testRoot 'Embedded Subtitle Proof (2001)'
    New-Item -ItemType Directory -Force -Path $movie | Out-Null
    $subtitlePath = Join-Path $testRoot 'embedded.srt'
    [System.IO.File]::WriteAllText($subtitlePath, "1`r`n00:00:00,000 --> 00:00:02,000`r`nSynthetic embedded subtitle`r`n", [System.Text.UTF8Encoding]::new($false))
    $video = Join-Path $movie 'Embedded Subtitle Proof (2001).mp4'
    & ffmpeg -hide_banner -loglevel error -y -f lavfi -i 'testsrc2=size=320x180:rate=24' -f lavfi -i 'sine=frequency=440:sample_rate=44100' -i $subtitlePath -t 12 -c:v libx264 -pix_fmt yuv420p -c:a aac -c:s mov_text -metadata:s:s:0 language=eng -movflags +faststart $video
    if ($LASTEXITCODE -ne 0) { throw 'Fixture generation failed' }
    Remove-Item -LiteralPath $subtitlePath
    & docker run -d --name $container --tmpfs /config --tmpfs /cache --mount "type=bind,source=$testRoot,target=/media,readonly" -p '127.0.0.1::8096' jellyfin/jellyfin:10.11
    if ($LASTEXITCODE -ne 0) { throw 'Disposable Jellyfin startup failed' }
    $address = & docker port $container 8096/tcp
    if ($LASTEXITCODE -ne 0 -or $address -notmatch '^127\.0\.0\.1:\d+$') { throw 'Unable to resolve temporary port' }
    $env:RYOT_SUBTITLE_PROOF_URL = "http://$address"
    $env:RYOT_SUBTITLE_PROOF_DATA = Join-Path $testRoot 'player-data'
    & node (Join-Path $PSScriptRoot 'embedded-subtitles.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Embedded subtitle proof failed' }
} finally {
    & docker rm -f $container 2>$null
    $env:RYOT_SUBTITLE_PROOF_URL = $previousUrl
    $env:RYOT_SUBTITLE_PROOF_DATA = $previousData
    if (Test-Path -LiteralPath $testRoot) {
        $resolvedRoot = (Resolve-Path -LiteralPath $testRoot).Path
        $expectedRoot = [System.IO.Path]::GetFullPath($testRoot).TrimEnd('\')
        $tempRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath()).TrimEnd('\') + '\'
        if ($resolvedRoot -ne $expectedRoot -or -not $resolvedRoot.StartsWith($tempRoot, [System.StringComparison]::OrdinalIgnoreCase)) { throw "Refusing to remove unexpected path: $resolvedRoot" }
        Remove-Item -LiteralPath $resolvedRoot -Recurse -Force
    }
}
