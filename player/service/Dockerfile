FROM node:24.22.1-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
RUN install -d -o node -g node -m 0700 /data
COPY --chown=node:node server.mjs jellyfin.mjs jellyfin-hls.mjs link-store.mjs torznab.mjs jacred.mjs ./
USER node
ENV PORT=3010 RYOT_PLAYER_DATA_DIR=/data
EXPOSE 3010
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD ["node","-e","fetch('http://127.0.0.1:3010/health').then(response=>process.exit(response.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server.mjs"]
