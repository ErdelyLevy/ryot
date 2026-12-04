# Архитектура Ryot v10.6.1

Документ описывает устройство исходников базового тега v10.6.1. Основные доказательства указаны как пути от корня репозитория; для конкретного поведения следует смотреть код, а не только это обзорное описание.

## Структура репозитория

Это монорепозиторий: Rust workspace с сервером и набором внутренних crates, Yarn workspaces для клиентских приложений и библиотек, а также отдельные интеграционные тесты и инфраструктурные файлы. Состав Rust workspace и точные версии общих зависимостей находятся в `Cargo.toml`; frontend workspaces, версия Yarn и Node указаны в корневом `package.json`, команды Turbo — в `turbo.json`.

- `apps/backend` — исполняемый Rust backend. `apps/backend/src/main.rs` загружает конфигурацию, подключается к PostgreSQL, запускает миграции, регистрирует HTTP-приложение и фоновые workers.
- `crates/models` — общие типы предметной области и SeaORM-модели; `crates/services` — операции и бизнес-процессы; `crates/resolvers` — GraphQL API; `crates/providers` — клиенты внешних каталогов; `crates/utils` — инфраструктурные утилиты. Границы crate видны из путевых зависимостей в `Cargo.toml`.
- `apps/frontend` — React 19 и React Router 7 с SSR. Файловые маршруты расположены в `apps/frontend/app/routes`; общие клиентские и серверные GraphQL-клиенты — `apps/frontend/app/lib/shared/react-query.ts` и `apps/frontend/app/lib/utilities.server.ts`.
- `libs/generated` хранит сгенерированные типы и документы GraphQL; `libs/graphql` — GraphQL-операции клиента; `libs/transactional` — почтовые шаблоны; `libs/ts-utils` — общие TypeScript-утилиты.
- `apps/docs` — документация и схема конфигурации; `apps/website` — отдельный сайт; `apps/browser-extension` и `apps/kodi` — клиентские интеграции.
- `tests` — интеграционные и security-тесты; `ci` — Caddy, Docker/Helm и CI/CD конфигурация.

## Backend, frontend и API

В форке Pro-функции доступны всем пользователям: backend возвращает `isServerKeyValidated: true` без проверки ключа через Unkey. Поле API и настройка `SERVER_PRO_KEY` сохранены для совместимости; настройка больше не влияет на доступ. См. [DECISIONS.md](DECISIONS.md).

Backend построен на Tokio, Axum и async-graphql. В `apps/backend/src/common.rs` собирается GraphQL schema из resolver-объектов и регистрируются HTTP-маршруты; GraphQL endpoint backend — `/graphql` (снаружи стандартный Caddy-маршрут `/backend/graphql`). Resolver crates делегируют прикладные действия service crates, которые обращаются к моделям и внешним провайдерам. `crates/resolvers/router/src/lib.rs` содержит обработчик GraphQL Playground.

Frontend запускается отдельным процессом на порту 3000, backend — на 5000; локальный Caddy на 8000 проксирует запросы согласно `apps/docs/src/contributing.md` и `ci/Caddyfile`. Frontend обслуживает GraphQL через собственный route `apps/frontend/app/routes/api.graphql.ts`: проверяет метод, origin, content type и authorization cookie, затем передает запрос к backend. Клиентские GraphQL-типы генерируются из backend schema; конфигурация codegen находится в `libs/generated/src/graphql/backend/codegen.ts`.

## Технологии и управление зависимостями

Rust edition 2024, версия toolchain закреплена в `rust-toolchain.toml`; версии библиотек зафиксированы точными версиями в `Cargo.toml` и `Cargo.lock`. Основные backend-компоненты: Tokio, Axum, async-graphql, SeaORM и SeaORM Migration. TypeScript-часть использует Node `24.22.1`, Yarn `4.1.1`, React 19, React Router 7 и Turbo; версии указаны в `package.json` и `apps/frontend/package.json`, разрешенные версии зависимостей закреплены в `yarn.lock`. Не обновляйте их в рамках обычных функциональных изменений без отдельного согласования.

## PostgreSQL, модели и миграции

PostgreSQL — основная БД. Backend подключается по `DATABASE_URL` (описание конфигурации — `apps/docs/src/includes/backend-config-schema.yaml`); доступ реализован через SeaORM. Таблицы отображаются сущностями в `crates/models/database/src`; barrel-модуль перечисляет их в `crates/models/database/src/lib.rs`. Миграции находятся в `crates/migrations/sql/src`, регистрируются в `crates/migrations/sql/src/lib.rs` и автоматически выполняются при старте backend через `Migrator::up` в `apps/backend/src/main.rs`. Переход со старых v9 миграций обрабатывается отдельно функцией `migrate_from_v9_if_applicable` в том же файле. Применяется forward-only подход: down-методы миграций пустые; правила проекта приведены в `AGENTS.md`.

Application cache также хранится в PostgreSQL, а не во внешнем Redis: структура таблицы создается миграцией `crates/migrations/sql/src/m20241004_create_application_cache.rs`, сущность описана в `crates/models/database/src/application_cache.rs`, операции и сроки хранения — в `crates/services/cache/src/lib.rs`. Этот cache используется, в частности, для сессий (`crates/services/session/src/lib.rs`) и OIDC state.

## Аутентификация и сессии

Backend поддерживает локальную аутентификацию и OIDC. OIDC-клиент создается в `crates/utils/oidc/src/lib.rs`; параметры issuer/client и callback URL берутся из конфигурации. `crates/services/user/src/oidc_operations.rs` реализует authorization-code flow с state, nonce и PKCE, проверку токенов и поиск/создание пользователя. Endpoint операции доступны через `crates/resolvers/user/authentication/src/lib.rs`. Сессии создаются, валидируются и отзываются через `crates/services/session/src/lib.rs`, а их значения хранятся в application cache; срок по умолчанию связан с настройкой срока действия токена. Frontend размещает cookie и передает bearer-токен при вызове API (`apps/frontend/app/lib/utilities.server.ts`, `apps/frontend/app/routes/api.graphql.ts`). Локальный вход, пароли и 2FA реализованы в `crates/services/user/src` и модели пользователя `crates/models/database/src/user.rs`.

Google OAuth как отдельный встроенный flow в найденных точках входа не выделен: конфигурация и backend используют общий OpenID Connect discovery; совместимость с Google определяется настройкой OIDC issuer и провайдера. Для конфигурации служат `SERVER_OIDC_ISSUER_URL`, `SERVER_OIDC_CLIENT_ID`, `SERVER_OIDC_CLIENT_SECRET` и `FRONTEND_URL`.

## Внешние интеграции и исходящий HTTP

Каталоги данных подключаются через отдельные crates в `crates/providers` (например, TMDB, TVDB, IGDB, AniList, Spotify, Audible и другие); импортеры и синхронизации реализованы в `crates/services/importer` и `crates/services/integration`. Документация пользовательских интеграций расположена в `apps/docs/src/integrations` и `apps/docs/src/importing`. HTTP-клиент по умолчанию строится в `crates/utils/common/src/lib.rs` на reqwest с User-Agent и таймаутом 15 секунд. OIDC использует отдельный reqwest-клиент без автоматического следования redirect (`crates/utils/oidc/src/lib.rs`); notification HTTP имеет отдельные настройки (`crates/services/notification/src/http.rs`).

В исходниках конфигурации не найдено единой настройки исходящего HTTP proxy или явной маршрутизации всех запросов через Xray. Поэтому перед включением обязательного прокси нужно отдельно проверить и спроектировать поддержку для каждого типа клиента (общие provider-клиенты, OIDC, уведомления и специальные интеграции); текущая архитектурная карта не предполагает, что Xray уже используется приложением.

## Фоновые задачи и кеширование

`apps/backend/src/main.rs` создает in-memory очереди Apalis для четырех классов задач (single, HP, MP, LP), регистрирует cron workers и параллельно запускает Axum. Уровни очередей и ограничения concurrency/rate задаются в регистрации workers. Cron-расписания загружаются из конфигурации. Диспетчеризация по классам находится в `apps/backend/src/job.rs`; конкретные действия делегируются соответствующим service crates: интеграциям, импорту/экспорту, аналитике, уведомлениям, fitness и metadata. Фоновую обработку можно отключить настройкой backend.

Очереди задач находятся в памяти процесса, поэтому их состояние само по себе не является устойчивым при перезапуске. Настройки расписаний и флага отключения находятся в `crates/config/definition/src/lib.rs` и сгенерированной документации `apps/docs/src/includes/backend-config-schema.yaml`.

## Тесты

Интеграционный пакет `tests` использует Vitest, Testcontainers для PostgreSQL, временные backend/frontend процессы и mock OIDC provider. Настройка окружения находится в `tests/vitest.config.ts`, `tests/src/setup/global-setup.ts`, `tests/src/setup/test-orchestrator.ts` и `tests/src/setup/mock-oidc-provider.ts`. Примеры проверки API, безопасности и интеграций: `tests/src/tests/authorization.test.ts`, `tests/src/tests/oidc-security.test.ts`, `tests/src/tests/registration-security.test.ts`, `tests/src/tests/integration-failures.test.ts`, `tests/src/tests/plex-webhook.test.ts`. Отдельные Rust unit tests находятся рядом с crates в `src` (например `crates/services/miscellaneous/lookup/src/tests`). Команды frontend и тестов следует запускать через Turbo, согласно `AGENTS.md`.

## Сборка и выполнение

Инструкции локальной разработки в исходной документации: `apps/docs/src/contributing.md`; там описаны Rust backend, Caddy reverse proxy, frontend и PostgreSQL. Frontend команды заданы в `apps/frontend/package.json`, общие Turbo-задачи — в `turbo.json`; backend запускается Cargo из корня workspace. Конфигурация контейнерного образа находится в `Dockerfile`, шаблоны развертывания — в `ci/helm/ryot`, Caddy — в `ci/Caddyfile`. Перед отдельной сборкой/публикацией образа нужно учесть, что существующий Dockerfile и CI workflow нельзя менять на этапе первоначальной документации.

## Лицензия и ограничения

Корневой `LICENSE` содержит лицензию GPL-3.0; идентификатор также указан в `apps/backend/Cargo.toml`. Перед распространением форка, изменением брендинга или публикацией контейнерных образов проверьте текст лицензии и обязательства по сохранению уведомлений. Текущая карта фиксирует архитектуру исходников; она не заменяет юридическую проверку.
