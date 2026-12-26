$ErrorActionPreference = 'Stop'
$testRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('ryot-audio-hls-' + [guid]::NewGuid().ToString('N'))
$container = 'ryot-audio-hls-' + [guid]::NewGuid().ToString('N').Substring(0, 12)
$previousUrl = $env:RYOT_AUDIO_HLS_URL
try {
    $movie = Join-Path $testRoot 'Audio HLS Proof (2001)'
    New-Item -ItemType Directory -Force -Path $movie | Out-Null
    $extension = if ($env:RYOT_AUDIO_HLS_MKV -eq '1') { 'mkv' } else { 'mp4' }
    $video = Join-Path $movie "Audio HLS Proof (2001).$extension"
    $containerArgs = if ($extension -eq 'mp4') { @('-movflags', '+faststart') } else { @() }
    & ffmpeg -hide_banner -loglevel error -y -f lavfi -i 'testsrc2=size=320x180:rate=24' -f lavfi -i 'sine=frequency=440:sample_rate=44100' -f lavfi -i 'sine=frequency=880:sample_rate=44100' -map 0:v -map 1:a -map 2:a -t 24 -c:v libx264 -g 48 -pix_fmt yuv420p -c:a aac -metadata:s:a:0 language=eng -metadata:s:a:1 language=jpn @containerArgs $video
    if ($LASTEXITCODE -ne 0) { throw 'Fixture generation failed' }
    $duration = & ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 $video
    if ($LASTEXITCODE -ne 0 -or [Math]::Abs([double]::Parse($duration, [Globalization.CultureInfo]::InvariantCulture) - 24) -gt 0.1) { throw 'Unexpected fixture duration' }
    Write-Output "Original $extension duration: $duration"
    & docker run -d --name $container --tmpfs /config --tmpfs /cache --mount "type=bind,source=$testRoot,target=/media,readonly" -p '127.0.0.1::8096' jellyfin/jellyfin:10.11
    if ($LASTEXITCODE -ne 0) { throw 'Disposable Jellyfin startup failed' }
    $address = & docker port $container 8096/tcp
    if ($LASTEXITCODE -ne 0 -or $address -notmatch '^127\.0\.0\.1:\d+$') { throw 'Unable to resolve temporary port' }
    $env:RYOT_AUDIO_HLS_URL = "http://$address"
    & node (Join-Path $PSScriptRoot 'audio-hls.mjs') --disposable
    if ($LASTEXITCODE -ne 0) { throw 'Audio HLS proof failed' }
    $copyCommands = & docker logs $container 2>&1 | Select-String -Pattern 'ffmpeg.*-codec:v:0 copy.*-codec:a:0 copy'
    if ($copyCommands.Count -ne 2) { throw 'Expected two FFmpeg stream copy commands' }
    $copyCommands | ForEach-Object { $_.Line }
} finally {
    & docker rm -f $container 2>$null
    $env:RYOT_AUDIO_HLS_URL = $previousUrl
    if (Test-Path -LiteralPath $testRoot) {
        $resolvedRoot = (Resolve-Path -LiteralPath $testRoot).Path
        $expectedRoot = [System.IO.Path]::GetFullPath($testRoot).TrimEnd('\')
        $tempRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath()).TrimEnd('\') + '\'
        if ($resolvedRoot -ne $expectedRoot -or -not $resolvedRoot.StartsWith($tempRoot, [System.StringComparison]::OrdinalIgnoreCase)) { throw "Refusing to remove unexpected path: $resolvedRoot" }
        Remove-Item -LiteralPath $resolvedRoot -Recurse -Force
    }
}
