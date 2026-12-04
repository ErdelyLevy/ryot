# Сборка и проверки

## Локальный цикл в Docker Desktop

Для полного цикла (проверки frontend, сборка и локальный запуск) в Windows при работающем Docker Desktop из корня репозитория:

```powershell
powershell -NoProfile -File .\ci\local\run.ps1
```

В VS Code ту же команду запускает задача `Ryot: проверить, собрать и запустить локально`: откройте папку проекта и нажмите `Ctrl+Shift+B` или выберите **Terminal → Run Build Task**. Вывод отображается в терминале VS Code. Задача запускается только вручную; `-ExecutionPolicy Bypass` действует лишь для этого процесса PowerShell и не меняет системную политику.

Либо выполните сборку и обновление приложения по отдельности:

```powershell
powershell -NoProfile -File .\ci\local\build.ps1
powershell -NoProfile -File .\ci\local\deploy.ps1
```

Для отдельной проверки типов и lint frontend без запуска тестов:

```powershell
powershell -NoProfile -File .\ci\local\check.ps1
```

Первая команда собирает текущие файлы в локальный образ `ryot-local:dev`; вторая создаёт резервную копию локальной БД и запускает только приложение в существующем окружении `tmp/local-ryot-copy` на `http://localhost:8001`. Сервер и GitHub не используются. Сборка включает незакоммиченные файлы, кроме исключённых в `ci/local/Dockerfile.dockerignore`; проверяйте `git status` и сохраняйте историю отдельными коммитами. `tmp`, включая дампы и секреты, не передаётся в контекст сборки. Образ предназначен для локальной разработки.

Резервные копии `pre-deploy-*.dump` содержат личные данные и остаются в игнорируемом `tmp/local-ryot-copy`; не добавляйте их в Git. Миграции приложения могут изменить локальную копию БД. Для возврата к исходному образу используйте базовый локальный Compose-файл без `ci/local/compose.override.yaml`; при необходимости отдельно восстановите подходящий дамп. Тесты требуют отдельного согласия по `AGENTS.md` и автоматически не запускаются.

Обезличенный шаблон локального окружения — `ci/local/compose.example.yaml`. При настройке на другой машине скопируйте его в новый `tmp/local-ryot-copy/compose.yaml`, создайте рядом `.env` с уникальными значениями `POSTGRES_PASSWORD` и `SERVER_ADMIN_ACCESS_TOKEN`, а также файл `integrations.env` с нужными параметрами API и OIDC (он может быть пустым). Не перезаписывайте существующие файлы окружения. Шаблон создаёт новую пустую БД; восстановление дампа выполняется отдельно. Приложение получает исходящий доступ к интернету, но плановые фоновые задачи отключены. Обращения к внешним API при ручных действиях могут затронуть реальные учётные записи.

Чтобы остановить локальные контейнеры с сохранением тома базы, используйте `docker compose -f tmp/local-ryot-copy/compose.yaml down`. Параметр `--volumes` дополнительно удаляет локальную БД: применяйте его только когда она больше не нужна и резервные копии проверены. Дампы, секреты и Docker-данные хранятся отдельно в `tmp/`; общую очистку Docker без проверки других проектов не выполняйте. При отсутствии `docker` в PATH его исполняемый файл находится в `%LOCALAPPDATA%/Programs/DockerDesktop/resources/bin/` для текущей пользовательской установки.

## Инструменты и зафиксированные версии

- Rust `1.93.1` — [`rust-toolchain.toml`](../../rust-toolchain.toml); зависимости Rust закреплены в [`Cargo.lock`](../../Cargo.lock), а релизная конфигурация включает LTO и один codegen unit в [`Cargo.toml`](../../Cargo.toml).
- Node.js `24.22.1`, Yarn `4.1.1`, Turbo `2.8.10` — [`package.json`](../../package.json); Yarn закреплён через [`.yarnrc.yml`](../../.yarnrc.yml) и vendored Yarn entry point.
- Dockerfile использует Node `24.22.1-bookworm-slim` и Caddy `2.9.1` ([`Dockerfile`](../../Dockerfile)).

Установите инструменты из списка и зависимости:

```sh
corepack yarn install --immutable
```

`--immutable` проверяет lockfile без его обновления.

## Команды

Из корня репозитория сначала подготовьте шаблоны уведомлений, которые backend включает при компиляции (та же последовательность задана в CI):

```sh
corepack yarn turbo run build --filter=@ryot/transactional
corepack yarn workspace @ryot/transactional copy-templates
```

Затем выполняйте нужные команды:

```sh
cargo build -p backend
cargo build -p backend --release
cargo clippy --workspace --all-targets
corepack yarn turbo run build
corepack yarn turbo run typecheck
corepack yarn turbo run lint
corepack yarn turbo run test
```

Для целевых задач frontend используйте Turbo-фильтр, например:

```sh
corepack yarn turbo run build --filter=@ryot/frontend
corepack yarn turbo run typecheck --filter=@ryot/frontend
corepack yarn turbo run test:unit --filter=@ryot/frontend
```

Turbo workspace и зависимости задач находятся в [`turbo.json`](../../turbo.json); инструкции проекта предпочитают Turbo для frontend-задач ([`AGENTS.md`](../../AGENTS.md)). Для актуального локального окружения используйте PostgreSQL 18 (`postgres:18-alpine` указан в руководстве upstream). Backend-тесты требуют доступной тестовой PostgreSQL-конфигурации; интеграционные тесты собраны в [`tests/`](../../tests/). Настройки CI перечисляют проверяемые задачи в [`.github/workflows/main.yml`](../../.github/workflows/main.yml).

## Docker-образ

Production Dockerfile строит frontend через `turbo prune`, устанавливает production-зависимости, затем копирует собранный backend-бинарник из `artifact/backend-${TARGETARCH}/backend`. Этот каталог должен быть подготовлен до Docker build; CI сначала собирает backend для `x86_64-unknown-linux-gnu` и `aarch64-unknown-linux-gnu`, затем передаёт артефакты Docker Buildx для `linux/amd64` и `linux/arm64` ([`.github/workflows/main.yml`](../../.github/workflows/main.yml), [`Dockerfile`](../../Dockerfile)). Следовательно, Dockerfile — часть release pipeline, а не автономная команда сборки backend.

CI устанавливает `UNKEY_ROOT_KEY` и `APP_VERSION` при сборке backend; в этом форке `UNKEY_ROOT_KEY` больше не используется. Для локальной сборки debug backend используйте локальный `.env` по инструкции в [LOCAL_SETUP.md](LOCAL_SETUP.md); не используйте production-секреты.

## Тесты и линтеры

Перед запуском тестов получите согласие пользователя согласно действующему `AGENTS.md`. При разработке выбирайте проверки и тесты по изменению; перед релизом собирайте backend в release и запускайте полный интеграционный набор. По умолчанию тестовый orchestrator ожидает `target/release/backend`. Для выборочных проверок можно собрать debug backend и задать абсолютный путь к нему в `RYOT_TEST_BACKEND_PATH`, затем запустить нужные тесты через Turbo. Тестовые сервисы создаются отдельно от существующей БД.

Frontend lint выполняется скриптом `biome check .`; frontend unit tests запускаются через `node --test test/*.test.mjs` (см. [`apps/frontend/package.json`](../../apps/frontend/package.json)). Корневые команды `lint`, `test`, `build` и `typecheck` запускают Turbo. Workflow `main.yml` настроен на push в ветку `main` и на теги, а для pull request выполняет основную цепочку только если сообщение коммита содержит `Run CI`. Перед использованием CI в форке на ветке `develop` потребуется отдельное согласованное изменение workflow.

## Сборка на Linux и публикация

Workflow [`main.yml`](../../.github/workflows/main.yml) собирает backend на Linux для x86_64 и aarch64, затем публикует multi-architecture образы в GHCR и Docker Hub. Тег релиза создаёт GitHub Release с changelog и запускает загрузку дополнительных артефактов. Helm chart публикуется отдельным workflow [`helm-release.yml`](../../.github/workflows/helm-release.yml) в OCI registry GHCR при событии release. На этом этапе эти workflow описывают upstream-публикацию; перед публикацией собственных образов форка следует отдельно проверить настройки репозитория, имена registry, права и секреты.
