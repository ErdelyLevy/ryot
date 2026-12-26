# Isolated TorrServer file-list test

Run from the repository root with Docker Desktop running:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File player/test/torrserver/run.ps1
```

The test starts the official `ghcr.io/yourok/torrserver:MatriX.152` image and a Node runner in a disposable internal Docker network, with no published ports. It constructs a synthetic torrent without trackers or peers. The Player client sends its magnet to `POST /torrents` with `action: add`, checks the hash and pending metadata state, then uploads the synthetic torrent through `POST /torrent/upload` (multipart field `file`). It checks `file_stats` (`id`, `path`, `length`) through the Player client and `POST /torrents` with `action: get` and `action: list`. The script removes its containers and network on completion.

This verifies metadata only. The synthetic bytes are not a video and no peer seeds them; obtaining metadata from peers, streaming, Range, authentication and isolation between Player users are not tested. See the [versioned upstream API definition](https://raw.githubusercontent.com/YouROK/TorrServer/MatriX.152/server/docs/swagger.json).

## Isolated video and browser check

With Docker Desktop, Node.js, Chrome and ffmpeg available:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File player/test/torrserver/fixture-stream.ps1 -Browser
```

This creates a short synthetic MP4 and a private torrent, served by Transmission and a local test tracker in an internal Docker network. It verifies authenticated Range access, then uses Chrome with an origin-specific local network permission to fetch a range, start the video and seek. The temporary proxy is exposed on loopback only, and the fixture removes its containers and files. Browser permission is granted by automation; the real permission prompt and a user's Windows installation remain untested.

The optional `-CheckAnonymous` check intentionally fails on MatriX.152: after the torrent has been added, a separate client without credentials can receive video by its known stream address. See [the upstream stream implementation](https://github.com/YouROK/TorrServer/blob/MatriX.152/server/web/api/stream.go). This check records the observed access boundary; it is not part of the passing browser test.

## Ryot Player browser acceptance

With the current frontend built and the local `ryot-player-concurrency-proof:local` backend image available:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File player/test/torrserver/fixture-stream.ps1 -FullPlayer
```

This adds a disposable Jackett with a synthetic indexer, Player, Jellyfin, Ryot and PostgreSQL. The browser connects to TorrServer, searches Jackett, selects the synthetic MP4, repeats the search to check that old file choices disappear, selects the file again, plays it and checks for progress through GraphQL. The same flow runs for an original movie card and a show card with S1E4 and S1E5, where only S1E5 receives progress and the show is not marked completed. The fixture uploads its torrent immediately before selection and verifies a byte range so that the local private test tracker remains usable. The normalized magnet sent by Ryot contains only the info hash, so this test does not establish peer discovery by DHT or tracker compatibility on public or private indexers. The Ryot frontend runs on loopback; a separate browser test above covers cross-origin local networking.
