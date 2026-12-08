# syntax=docker/dockerfile:1
FROM node:24.22.1-bookworm-slim AS javascript-base
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
COPY . .
RUN find apps libs ci tests -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.js' -o -name '*.mjs' -o -name '*.cjs' -o -name '*.json' -o -name '*.css' -o -name '*.md' -o -name '*.sh' -o -name '*.yaml' -o -name '*.yml' -o -name '*.graphql' -o -name 'Caddyfile' \) -exec sed -i 's/\r$//' {} +
RUN --mount=type=cache,target=/root/.yarn/berry/cache corepack yarn install --immutable

FROM javascript-base AS checks
RUN corepack yarn turbo run typecheck --filter=@ryot/frontend && corepack yarn turbo run lint --filter=@ryot/frontend

FROM javascript-base AS javascript
RUN corepack yarn turbo run build --filter=@ryot/transactional && corepack yarn workspace @ryot/transactional copy-templates
RUN --mount=type=cache,target=/root/.yarn/berry/cache corepack yarn turbo run build --filter=@ryot/frontend && corepack yarn workspaces focus @ryot/frontend --production

FROM rust:1.93.1-bookworm AS backend
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends clang libssl-dev pkg-config && rm -rf /var/lib/apt/lists/*
COPY . .
COPY --from=javascript /app/crates/services/notification/templates/ ./crates/services/notification/templates/
ARG APP_VERSION=0.0.0
ENV APP_VERSION=${APP_VERSION}
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/usr/local/cargo/git --mount=type=cache,target=/app/target cargo build --locked --release -p backend && cp /app/target/release/backend /tmp/backend

FROM node:24.22.1-bookworm-slim
ARG APP_VERSION=0.0.0
ARG GIT_COMMIT=unknown
LABEL org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${GIT_COMMIT}"
RUN apt-get update && apt-get install -y --no-install-recommends wget curl ca-certificates procps libc6 && rm -rf /var/lib/apt/lists/*
COPY --from=caddy:2.9.1 /usr/bin/caddy /usr/local/bin/caddy
RUN npm install --global concurrently@9.1.2 && useradd -m -u 1001 ryot
COPY --from=javascript /app/ci/run-container.sh /usr/local/bin/run-container.sh
RUN chmod +x /usr/local/bin/run-container.sh
WORKDIR /home/ryot
USER ryot
COPY --from=javascript /app/ci/Caddyfile /etc/caddy/Caddyfile
COPY --from=javascript --chown=ryot:ryot /app/apps/frontend/node_modules ./node_modules
COPY --from=javascript --chown=ryot:ryot /app/apps/frontend/package.json ./package.json
COPY --from=javascript --chown=ryot:ryot /app/apps/frontend/server.mjs ./server.mjs
COPY --from=javascript --chown=ryot:ryot /app/apps/frontend/build ./build
COPY --from=backend --chown=ryot:ryot /tmp/backend /usr/local/bin/backend
CMD ["/usr/local/bin/run-container.sh"]
