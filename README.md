<h1 align="center">Ryot</h1>

<h3 align="center">
  A self hosted platform for tracking various facets of your life - media, fitness and more.
</h3>

<br/>

<div align="center">
  <a href="https://github.com/ignisda/ryot/stargazers">
    <img alt="GitHub Repo stars" src="https://img.shields.io/github/stars/ignisda/ryot">
  </a>
  <a href="https://github.com/ignisda/ryot/releases">
    <img alt="GitHub release" src="https://img.shields.io/github/v/release/ignisda/ryot">
  </a>
  <a href="https://github.com/ignisda/ryot/blob/main/LICENSE">
    <img alt="License" src="https://img.shields.io/badge/license-GPLv3-purple">
  </a>
  <a href="https://hub.docker.com/r/ignisda/ryot">
    <img alt="Docker pulls" src="https://img.shields.io/docker/pulls/ignisda/ryot">
  </a>
  <a href="https://discord.gg/D9XTg2a7R8">
    <img alt="Discord" src="https://img.shields.io/discord/1239445721502056459?label=discord">
  </a>
</div>

<p align="center">
    <a href="https://docs.ryot.io" target="_blank">Documentation</a> •
    <a href="https://demo.ryot.io/_s/acl_vUMPnPirkHlT" target="_blank">Live Demo</a> •
    <a href="https://discord.gg/D9XTg2a7R8" target="_blank">Discord</a> •
    <a href="https://ryot.io/features" target="_blank">Pro Features</a>
</p>

<br/>

<p align="center">
  <img src="apps/website/public/cta-image.png" alt="Ryot Dashboard" width="700">
</p>

## This fork: Wheel of Next integration

The current fork version is **10.6.5-wn.1**, based on upstream Ryot v10.6.5.
The version is recorded in [VERSION](VERSION); images are published to
`ghcr.io/erdelylevy/ryot` with version and commit SHA tags.

This fork embeds Wheel of Next in the Ryot interface. The Wheel page uses the
current Ryot session and provides a weighted wheel, presets, virtual
collections, spin history, and account-synchronised spin settings. It is
primarily designed for desktop use.

The integration is developed across two repositories and runs as two services:

- **Ryot** (this repository) contains the interface, authentication, and a
  server route that forwards Wheel requests.
- **[Wheel of Next](https://github.com/ErdelyLevy/Wheel-of-Next)** contains the
  wheel API, its selection and history logic, and Liquibase migrations.
- Both services share PostgreSQL. Ryot initializes its schema first; Wheel then
  applies its own migrations. Wheel validates the Ryot session through GraphQL
  and scopes requests to that user.

The integrated services are deployed together. Wheel accepts both a verified
Ryot user ID and the same user's verified legacy OIDC ID when reading existing
data; new records use the Ryot ID. The production transition included a
separately verified owner mapping for four history records. Unmapped records
are preserved and must not be assigned automatically. Liquibase schema
migrations do not transfer ownership for other installations. See
[integration notes](docs/development/WHEEL-INTEGRATION.md) and
[decisions](docs/development/DECISIONS.md) before working with existing data.
The integration notes include historical plans as well as completed work.

### Run the integrated development environment

The supplied local workflow uses Docker Desktop and PowerShell on Windows.
Check out `production` in this repository and
`main` in Wheel of Next. Place the repositories next to one
another, with the Wheel directory named `Wheel of Next`:

```text
Git/
  ryot/
  Wheel of Next/
```

From the Ryot directory, run:

```powershell
.\ci\local\wheel-up.ps1
```

The script builds the local images and starts a separate Compose project. The
first run creates a PostgreSQL volume; later runs reuse it. Open **http://localhost:8002**, sign in or create a
local Ryot account, and select Wheel from the menu. Ryot is published only on
loopback; PostgreSQL and Wheel do not expose host ports. Local configuration and
generated secrets live under the ignored `tmp/wheel-integration/` directory.

The database is empty on the first run. Existing installations and OIDC login
require separate configuration; do not point this development environment at a
production database. The isolated backup/OIDC-copy workflow is described in the
[integration notes](docs/development/WHEEL-INTEGRATION.md).

## Upstream Ryot quick start

The following example runs the upstream Ryot image **without** the Wheel
integration. Use the local workflow above to develop or try this fork's Wheel
screen.

Create a `docker-compose.yml` file:

```yaml
services:
  ryot-db:
    restart: unless-stopped
    image: postgres:18-alpine
    environment:
      - POSTGRES_PASSWORD=postgres
    volumes:
      - postgres_storage:/var/lib/postgresql

  ryot:
    image: ignisda/ryot:v10
    restart: unless-stopped
    ports:
      - "8000:8000"
    environment:
      - SERVER_ADMIN_ACCESS_TOKEN=CHANGE_ME_TO_A_LONG_RANDOM_STRING
      - DATABASE_URL=postgres://postgres:postgres@ryot-db:5432/postgres

volumes:
  postgres_storage:
```

Then run `docker compose up -d` and visit `http://localhost:8000`. For production setups, see the [installation guide](https://docs.ryot.io).

## What is Ryot?

Ryot (**R**oll **Y**our **O**wn **T**racker), pronounced "riot", is a self-hosted tracker for your media consumption and fitness activities. Track the books you read, shows you watch, games you play, and workouts you complete - all in one place with a clean interface and insightful statistics.

## Demo

Try the [live demo](https://demo.ryot.io/_s/acl_vUMPnPirkHlT) to explore the interface. Demo data resets every 24 hours.

### Media Tracking

- Track movies, TV shows, anime, manga, books, audiobooks, podcasts, music and video games
- Import from Goodreads, Trakt, MyAnimeList, Audiobookshelf [and more](https://docs.ryot.io/importing/overview.html)
- Automatic tracking via Jellyfin, Plex, Kodi, Emby [integrations](https://docs.ryot.io/integrations/overview.html)

### Fitness

- Log workouts with a comprehensive exercise database
- Track body measurements over time
- Monitor progress with detailed graphs

<p align="center">
  <img src="apps/website/public/features/measurements-graph.png" alt="Workout tracking" width="250">
  <img src="apps/website/public/features/exercise-dataset.png" alt="Measurements" width="250">
</p>

### Technical

- Self-hosted with full data ownership
- OpenID Connect [authentication](https://docs.ryot.io/guides/authentication.html)
- Notifications via Discord, Ntfy, Apprise
- [GraphQL API](https://app.ryot.io/backend/graphql) for custom integrations
- PWA support for mobile use
- Written in Rust for performance

## Pro Version

This fork enables features marked Pro for all users without a Pro key or an external key verification service. Integrations may still require their own credentials. Upstream Ryot has different licensing and availability; see [upstream Pro features](https://ryot.io/features).

## Community

Questions or feedback? Join the [Discord server](https://discord.gg/D9XTg2a7R8) or open a [GitHub issue](https://github.com/ignisda/ryot/issues).

## Acknowledgements

- Inspired by [MediaTracker](https://github.com/bonukai/MediaTracker)
- Exercise data from [Free Exercise DB](https://github.com/yuhonas/free-exercise-db)
- Thanks to all [contributors](https://github.com/IgnisDa/ryot/graphs/contributors)

<details>
<summary><strong>Migrating from v9?</strong></summary>

If you were using v9.* of Ryot, please read the [migration guide](https://docs.ryot.io/migration.html#from-v9-to-v10) for instructions to upgrade to v10.

</details>
