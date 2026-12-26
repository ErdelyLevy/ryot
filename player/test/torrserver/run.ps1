$ErrorActionPreference = 'Stop'
$suffix = [guid]::NewGuid().ToString('N').Substring(0, 10)
$network = "ryot-torr-fixture-$suffix"
$server = "ryot-torr-server-$suffix"
$runner = "ryot-torr-runner-$suffix"
try {
    & docker network create --internal $network | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Network creation failed' }
    & docker run -d --name $server --network $network --network-alias torrserver -e TS_PORT=8090 -e TS_DONTKILL=1 ghcr.io/yourok/torrserver:MatriX.152 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'TorrServer failed to start' }
    & docker run --name $runner --network $network --mount "type=bind,source=$PSScriptRoot\verify.mjs,target=/verify.mjs,readonly" --mount "type=bind,source=$PSScriptRoot\..\..\service\torrserver.mjs,target=/torrserver.mjs,readonly" node:24.22.1-bookworm-slim node /verify.mjs
    if ($LASTEXITCODE -ne 0) { throw 'TorrServer verification failed' }
} finally {
    & docker rm -f $runner $server 2>$null | Out-Null
    & docker network rm $network 2>$null | Out-Null
}
