$ErrorActionPreference = 'Stop'
$testRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('ryot-hls-lifecycle-' + [guid]::NewGuid().ToString('N'))
$container = 'ryot-hls-lifecycle-' + [guid]::NewGuid().ToString('N').Substring(0, 12)
$previousUrl = $env:RYOT_HLS_LIFECYCLE_URL
try {
    $movie = Join-Path $testRoot 'HLS Lifecycle Proof (2001)'
    New-Item -ItemType Directory -Force -Path $movie | Out-Null
    $video = Join-Path $movie 'HLS Lifecycle Proof (2001).mp4'
    & ffmpeg -hide_banner -loglevel error -y -f lavfi -i 'testsrc2=size=320x180:rate=24' -f lavfi -i 'sine=frequency=440:sample_rate=44100' -f lavfi -i 'sine=frequency=880:sample_rate=44100' -map 0:v -map 1:a -map 2:a -t 24 -c:v libx264 -g 48 -pix_fmt yuv420p -c:a aac -metadata:s:a:0 language=eng -metadata:s:a:1 language=jpn -movflags +faststart $video
    if ($LASTEXITCODE -ne 0) { throw 'Fixture generation failed' }
    $shortVideo = Join-Path $testRoot 'short.mp4'
    Move-Item -LiteralPath $video -Destination $shortVideo
    & ffmpeg -hide_banner -loglevel error -y -stream_loop 299 -i $shortVideo -map 0 -c copy -movflags +faststart $video
    if ($LASTEXITCODE -ne 0) { throw 'Long fixture generation failed' }
    Remove-Item -LiteralPath $shortVideo
    $duration = & ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 $video
    if ($LASTEXITCODE -ne 0 -or [Math]::Abs([double]::Parse($duration, [Globalization.CultureInfo]::InvariantCulture) - 7200) -gt 10) { throw 'Unexpected fixture duration' }
    Write-Output "Original MP4 duration: $duration"
    & docker run -d --name $container --cpus 1 --tmpfs /config --tmpfs /cache --mount "type=bind,source=$testRoot,target=/media,readonly" -p '127.0.0.1::8096' jellyfin/jellyfin:10.11
    if ($LASTEXITCODE -ne 0) { throw 'Disposable Jellyfin startup failed' }
    $address = & docker port $container 8096/tcp
    if ($LASTEXITCODE -ne 0 -or $address -notmatch '^127\.0\.0\.1:\d+$') { throw 'Unable to resolve temporary port' }
    $env:RYOT_HLS_LIFECYCLE_URL = "http://$address"
    $env:RYOT_HLS_LIFECYCLE_CONTAINER = $container
    $env:RYOT_HLS_LIFECYCLE_DATA = Join-Path $testRoot 'player-data'
    & node (Join-Path $PSScriptRoot 'hls-lifecycle.mjs') --disposable
    if ($LASTEXITCODE -ne 0) { throw 'HLS lifecycle proof failed' }
} finally {
    & docker rm -f $container 2>$null
    $env:RYOT_HLS_LIFECYCLE_URL = $previousUrl
    if (Test-Path -LiteralPath $testRoot) {
        $resolvedRoot = (Resolve-Path -LiteralPath $testRoot).Path
        $expectedRoot = [System.IO.Path]::GetFullPath($testRoot).TrimEnd('\')
        $tempRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath()).TrimEnd('\') + '\'
        if ($resolvedRoot -ne $expectedRoot -or -not $resolvedRoot.StartsWith($tempRoot, [System.StringComparison]::OrdinalIgnoreCase)) { throw "Refusing to remove unexpected path: $resolvedRoot" }
        Remove-Item -LiteralPath $resolvedRoot -Recurse -Force
    }
}
