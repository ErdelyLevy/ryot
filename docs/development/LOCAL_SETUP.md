# Локальная настройка

## Требования

- Git.
- Rust `1.93.1` из [`rust-toolchain.toml`](../../rust-toolchain.toml).
- Node.js `24.22.1` и Yarn `4.1.1` из [`package.json`](../../package.json) и [`.yarnrc.yml`](../../.yarnrc.yml). В Node.js 24 обычно доступен Corepack; проверьте его командой `corepack --version`, затем активируйте закреплённый Yarn через `corepack yarn --version`.
- PostgreSQL 18 или совместимый сервер PostgreSQL.
- Caddy версии 2.7 или новее для локального reverse proxy. Эти требования и базовая схема запуска также описаны в [`apps/docs/src/contributing.md`](../../apps/docs/src/contributing.md).
- Docker — удобный способ запустить PostgreSQL; для обычной разработки Docker не обязателен.

## Установка и запуск

Из корня репозитория установите JS-зависимости и запустите PostgreSQL:

```sh
corepack yarn install --immutable
docker run --name ryot-postgres -e POSTGRES_PASSWORD=postgres -e POSTGRES_USER=postgres -e POSTGRES_DB=postgres -p 5432:5432 -d postgres:18-alpine
```

Создайте в корне `.env`:

```dotenv
APP_VERSION=v10.6.1
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres
UNKEY_ROOT_KEY=dummy-root-key
```

Backend в debug-режиме загружает `.env` автоматически ([`apps/backend/src/main.rs`](../../apps/backend/src/main.rs)). `UNKEY_ROOT_KEY` требуется текущей конфигурации для окружений, где эта интеграция задействована; в локальном примере используйте только фиктивное значение. Дополнительные параметры и их назначения перечислены в [`apps/docs/src/configuration.md`](../../apps/docs/src/configuration.md).

Перед запуском backend сгенерируйте файлы шаблонов писем, необходимые для компиляции backend (последовательность соответствует CI):

```sh
corepack yarn turbo run build --filter=@ryot/transactional
corepack yarn workspace @ryot/transactional copy-templates
```

Запустите backend, Caddy и frontend в отдельных терминалах:

```sh
cargo run -p backend
caddy run --config ci/Caddyfile
corepack yarn turbo run dev --filter=@ryot/frontend
```

Caddy проксирует frontend на порт 3000 и backend на 5000; пользовательский интерфейс доступен на `http://localhost:8000`. Маршруты прокси определены в [`ci/Caddyfile`](../../ci/Caddyfile), а скрипты frontend — в [`apps/frontend/package.json`](../../apps/frontend/package.json).

Для разработки экспорта потребуется отдельный S3-совместимый RustFS на `localhost:9000`, как указано в [руководстве по разработке upstream](../../apps/docs/src/contributing.md) и документации по [экспорту](../../apps/docs/src/exporting.md). Интеграции с внешними каталогами могут требовать собственных API-ключей; смотрите таблицу конфигурации.

## Windows, WSL2 и Docker

Репозиторий не содержит отдельной инструкции или CI-проверки Windows. В Windows предпочтительно вести Rust-разработку в WSL2 (Linux) либо использовать Linux-контейнер/удалённую Linux-среду, поскольку release pipeline собирает Linux-цели, а production-образ основан на Linux. Вариант с Docker позволяет изолировать PostgreSQL; Caddy, Rust и Node можно запускать в WSL2. Для сборки всего production-образа нужны backend-артефакты, которые Dockerfile ожидает в `artifact/`; обычный локальный `docker build` без предварительной сборки этих артефактов не является полным рецептом разработки.

## Переменные окружения

Не добавляйте реальные ключи внешних сервисов и производственные секреты в `.env`, Git или документацию. Файл `.env` предназначен только для локального запуска; полный перечень параметров генерируется/описывается конфигурацией backend и опубликован в [`apps/docs/src/configuration.md`](../../apps/docs/src/configuration.md).
