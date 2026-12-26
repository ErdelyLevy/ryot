# Browser acceptance for Ryot + Jellyfin (Windows)

For automatic setup and cleanup of the entire disposable stack, see the
[parent README](../README.md). The instructions below describe a manual setup
for running the browser scenarios against an already prepared test backend.

These scenarios exercise the actual Ryot frontend, backend, Player and Jellyfin.
They register a new Ryot account and metadata card per scenario. The accounts and
cards remain in the test database until the disposable stack is removed.

## Prerequisites

* Windows, Node.js 22+, Chrome with H.264/AAC support, Docker Desktop and FFmpeg.
* A **disposable** Ryot backend with the current playback schema and password
  registration enabled. Use a newly created test database, an isolated Compose
  project and no production credentials. The frontend and Jellyfin must also
  belong to that test stack.
* A local development frontend with dependencies installed (including generated
  GraphQL types), connected to the disposable backend and Player.
* The synthetic Jellyfin library seeded by the parent directory's
  [probe.mjs](../probe.mjs). It contains movies, an unsupported MKV fixture and a series with S1E4/S1E5
  and a dedicated account with access to both.

The default URLs are http://127.0.0.1:19480 for the frontend and
http://127.0.0.1:11303/backend/graphql for GraphQL. To use different local
ports, set RYOT_PROOF_FRONTEND_URL and RYOT_PROOF_GRAPHQL_URL. Both URLs
must use explicit IPv4 loopback addresses and ports. The browser executable
defaults to the normal Chrome installation path. Set RYOT_PROOF_CHROME if
Chrome is installed elsewhere.

## Preparing the test stack

Start a fresh Ryot backend on port 11303 with its GraphQL endpoint exposed
under /backend/graphql. Its database must be disposable, and all background
services and credentials must belong to the test environment.

In a PowerShell terminal, from the repository root, create the Jellyfin
fixtures and start the same isolated Compose services used by the standalone
Jellyfin acceptance test. Keep this terminal open for cleanup.

```powershell
$fixtureProject = 'ryot-browser-test-' + [guid]::NewGuid().ToString('N').Substring(0,12)
$fixtureRoot = Join-Path ([System.IO.Path]::GetTempPath()) $fixtureProject
$env:RYOT_PROOF_LIBRARY_DIR = Join-Path $fixtureRoot 'library'
$env:RYOT_PROOF_SERVICE_DIR = (Resolve-Path player/service).Path
$movieA = Join-Path $env:RYOT_PROOF_LIBRARY_DIR 'a\Ryot Proof Alpha (2001)'
$movieB = Join-Path $env:RYOT_PROOF_LIBRARY_DIR 'b\Ryot Proof Beta (2002)'
$unsupported = Join-Path $env:RYOT_PROOF_LIBRARY_DIR 'a\Ryot Proof Unsupported (2003)'
$versions = Join-Path $env:RYOT_PROOF_LIBRARY_DIR 'a\Ryot Proof Variants (2004)'
$season = Join-Path $env:RYOT_PROOF_LIBRARY_DIR 'shows\Ryot Proof Series\Season 01'
try {
    foreach ($directory in @($movieA,$movieB,$season,$unsupported,$versions)) {
        New-Item -ItemType Directory -Force -Path $directory | Out-Null
    }
    $video = Join-Path $fixtureRoot 'fixture.mp4'
    ffmpeg -hide_banner -loglevel error -y -f lavfi -i 'testsrc2=size=320x180:rate=24' -f lavfi -i 'sine=frequency=440:sample_rate=44100' -t 12 -c:v libx264 -pix_fmt yuv420p -c:a aac -movflags +faststart $video
    if ($LASTEXITCODE -ne 0) { throw 'Fixture generation failed' }
    Copy-Item $video (Join-Path $movieA 'Ryot Proof Alpha (2001).mp4')
    [System.IO.File]::WriteAllText((Join-Path $movieA 'Ryot Proof Alpha (2001).en.srt'), "1`r`n00:00:00,000 --> 00:00:02,000`r`nSynthetic subtitle`r`n", [System.Text.UTF8Encoding]::new($false))
    Copy-Item $video (Join-Path $movieB 'Ryot Proof Beta (2002).mp4')
    Copy-Item $video (Join-Path $season 'Ryot Proof Series S01E04.mp4')
    Copy-Item $video (Join-Path $season 'Ryot Proof Series S01E05.mp4')
    ffmpeg -hide_banner -loglevel error -y -i $video -c copy (Join-Path $unsupported 'Ryot Proof Unsupported (2003).mkv')
    if ($LASTEXITCODE -ne 0) { throw 'Unsupported-container fixture generation failed' }
    Copy-Item $video (Join-Path $versions 'Ryot Proof Variants (2004) - 720p.mp4')
    Copy-Item (Join-Path $unsupported 'Ryot Proof Unsupported (2003).mkv') (Join-Path $versions 'Ryot Proof Variants (2004) - 1080p.mkv')
    docker compose -p $fixtureProject -f player/test/jellyfin/compose.yaml up -d --build
    if ($LASTEXITCODE -ne 0) { throw 'Fixture startup failed' }
    node player/test/jellyfin/probe.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Fixture provisioning failed' }
    Read-Host 'Run the browser checks in a second terminal, then press Enter for cleanup'
} finally {
    docker compose -p $fixtureProject -f player/test/jellyfin/compose.yaml down --volumes --remove-orphans --rmi local
    if ($LASTEXITCODE -ne 0) { Write-Warning "Fixture cleanup failed: $fixtureProject" }
    if (Test-Path -LiteralPath $fixtureRoot) {
        $resolvedFixture = (Resolve-Path -LiteralPath $fixtureRoot).Path
        $expectedFixture = [System.IO.Path]::GetFullPath($fixtureRoot)
        $tempRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath()).TrimEnd('\') + '\'
        if ($resolvedFixture -ne $expectedFixture -or -not $resolvedFixture.StartsWith($tempRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "Unexpected temporary directory: $resolvedFixture"
        }
        Remove-Item -LiteralPath $resolvedFixture -Recurse -Force
    }
}
```

Ports 19337 and 19338 must be free beforehand. In a separate PowerShell
terminal, start the development frontend with these environment variables.

```powershell
$env:API_URL = 'http://127.0.0.1:11303/backend'
$env:RYOT_PLAYER_SERVICE_URL = 'http://127.0.0.1:19338'
$env:RYOT_PLAYER_INTERNAL_KEY = 'local-jellyfin-proof-internal-key-9271'
$env:FRONTEND_HOST = '127.0.0.1'
$env:FRONTEND_PORT = '19480'
yarn workspace @ryot/frontend exec react-router dev --host 127.0.0.1 --port 19480 --strictPort
```

Run it without RYOT_PLAYER_FIXTURE_DIR and other synthetic-stream overrides.
The browser should link the fixture-only Jellyfin account and stream its video.

## Run

In another PowerShell terminal, from the repository root:

```powershell
node player/test/jellyfin/browser/movie.mjs --disposable
node player/test/jellyfin/browser/show.mjs --disposable
node player/test/jellyfin/browser/devices.mjs --disposable
node player/test/jellyfin/browser/versions.mjs --disposable
node player/test/jellyfin/browser/recovery.mjs --disposable
```

The --disposable switch is obligatory because the tests write to the database.
Each command must exit with code 0. On failure it emits an error and attempts
to close its dedicated Chrome process tree and remove the temporary profile.
The scripts never shut down the supplied test backend or frontend. When the
checks finish, stop the test frontend, clean up the fixture project in the
first terminal and tear down the disposable Ryot database using the project
that created it.

The movie case covers actual playback, persisted progress, resume after reload,
seek-to-end protection and completion in the original history entry. The show
case launches S1E5 from the season dialog and checks that only this episode is
completed. The two-device case uses separate Chrome profiles and verifies
server-side resume, explicit progress ownership transfer, rejection of stale
writes and replay opening a new history entry.

The versions case checks that a playable MP4 can be chosen while an
incompatible MKV version is shown as unavailable.
The recovery case interrupts a pending record, terminates the browser, and
checks that the event is delivered after reopening the same file and profile.

The MAL anime scenario requires a seeded MAL metadata record and is outside
this runner. No SQL modifications to metadata are made.
