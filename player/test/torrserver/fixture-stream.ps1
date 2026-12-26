param([switch]$Browser, [switch]$CheckAnonymous, [switch]$FullPlayer)
$ErrorActionPreference = 'Stop'
$suffix = [guid]::NewGuid().ToString('N').Substring(0, 10)
$network = "ryot-torr-video-$suffix"
$server = "ryot-torr-video-server-$suffix"
$tracker = "ryot-torr-video-tracker-$suffix"
$seeder = "ryot-torr-video-seeder-$suffix"
$runner = "ryot-torr-video-runner-$suffix"
$proxy = "ryot-torr-video-proxy-$suffix"
$anonymous = "ryot-torr-video-anonymous-$suffix"
$directory = Join-Path $env:TEMP "ryot-torr-video-$suffix"
$video = Join-Path $directory 'fixture.mp4'
$torrent = Join-Path $directory 'fixture.torrent'
$accounts = Join-Path $directory 'accs.db'
$result = Join-Path $directory 'result.json'
$previousPort = $env:RYOT_TORR_VIDEO_PORT
$previousInfo = $env:RYOT_TORR_VIDEO_INFO
$previousHash = $env:RYOT_FIXTURE_MAGNET_HASH
$previousFull = $env:RYOT_PROOF_FULL_LOCAL
try {
    New-Item -ItemType Directory -Path $directory | Out-Null
    [IO.File]::WriteAllText($accounts, '{"probe":"probe-pass"}', [Text.UTF8Encoding]::new($false))
    & ffmpeg -hide_banner -loglevel error -y -f lavfi -i 'testsrc2=size=320x180:rate=24' -f lavfi -i 'sine=frequency=440:sample_rate=44100' -t 5 -c:v libx264 -pix_fmt yuv420p -c:a aac -movflags +faststart $video
    if ($LASTEXITCODE -ne 0) { throw 'Fixture video creation failed' }
    & docker run --rm --network none --entrypoint transmission-create --mount "type=bind,source=$directory,target=/data" lscr.io/linuxserver/transmission:latest -p -t 'http://fixture-tracker:6969/announce' -o /data/fixture.torrent /data/fixture.mp4 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Torrent fixture creation failed' }
    & docker network create --internal $network | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Network creation failed' }
    & docker run -d --name $tracker --network $network --network-alias fixture-tracker --mount "type=bind,source=$PSScriptRoot\fixture-tracker.mjs,target=/fixture-tracker.mjs,readonly" node:24.22.1-bookworm-slim node /fixture-tracker.mjs | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Fixture tracker failed to start' }
    & docker run -d --name $seeder --network $network --network-alias fixture-seeder --entrypoint transmission-cli --mount "type=bind,source=$directory,target=/data" lscr.io/linuxserver/transmission:latest -M -et -p 51413 -g /tmp/transmission -w /data /data/fixture.torrent | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Fixture seeder failed to start' }
    & docker run -d --name $server --network $network --network-alias torrserver -e TS_PORT=8090 -e TS_DONTKILL=1 -e TS_HTTPAUTH=1 ghcr.io/yourok/torrserver:MatriX.152 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'TorrServer failed to start' }
    & docker cp $accounts "${server}:/opt/ts/config/accs.db"
    if ($LASTEXITCODE -ne 0) { throw 'Fixture authentication setup failed' }
    & docker restart $server | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'TorrServer restart failed' }
    & docker run --name $runner --network $network --mount "type=bind,source=$PSScriptRoot\fixture-stream.mjs,target=/fixture-stream.mjs,readonly" --mount "type=bind,source=$directory,target=/data" node:24.22.1-bookworm-slim node /fixture-stream.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Stream fixture failed' }
    if ($CheckAnonymous) {
        & docker run --name $anonymous --network $network --mount "type=bind,source=$PSScriptRoot\fixture-anonymous.mjs,target=/fixture-anonymous.mjs,readonly" --mount "type=bind,source=$directory,target=/data,readonly" node:24.22.1-bookworm-slim node /fixture-anonymous.mjs
        if ($LASTEXITCODE -ne 0) { throw 'Anonymous stream verification failed' }
    }
    if ($Browser -or $FullPlayer) {
        & docker run -d --name $proxy -p '127.0.0.1::8090' --mount "type=bind,source=$PSScriptRoot\fixture-proxy.mjs,target=/fixture-proxy.mjs,readonly" node:24.22.1-bookworm-slim node /fixture-proxy.mjs | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Fixture proxy failed to start' }
        & docker network connect $network $proxy
        if ($LASTEXITCODE -ne 0) { throw 'Fixture proxy network failed' }
        $env:RYOT_TORR_VIDEO_PORT = (docker port $proxy 8090).Split(':')[-1].Trim()
        $env:RYOT_TORR_VIDEO_INFO = $result
        if ($FullPlayer) {
            $env:RYOT_FIXTURE_MAGNET_HASH = (Get-Content -LiteralPath $result -Raw | ConvertFrom-Json).hash
            $env:RYOT_PROOF_FULL_LOCAL = '1'
            & "$PSScriptRoot\..\jackett\run.ps1" -Browser
            if ($LASTEXITCODE -ne 0) { throw 'Full Player fixture failed' }
        } else {
            & node (Join-Path $PSScriptRoot 'browser-video.mjs') --disposable
            if ($LASTEXITCODE -ne 0) { throw 'Browser video fixture failed' }
        }
    }
} finally {
    [Environment]::SetEnvironmentVariable('RYOT_TORR_VIDEO_PORT', $previousPort, 'Process')
    [Environment]::SetEnvironmentVariable('RYOT_TORR_VIDEO_INFO', $previousInfo, 'Process')
    [Environment]::SetEnvironmentVariable('RYOT_FIXTURE_MAGNET_HASH', $previousHash, 'Process')
    [Environment]::SetEnvironmentVariable('RYOT_PROOF_FULL_LOCAL', $previousFull, 'Process')
    & docker rm -f $runner $server $seeder $tracker $proxy $anonymous 2>$null | Out-Null
    & docker network rm $network 2>$null | Out-Null
    Remove-Item -LiteralPath $torrent, $video, $accounts, $result -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $directory -ErrorAction SilentlyContinue
}
