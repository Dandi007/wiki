ARG MAIN_BASE=node:24.22.1-bookworm-slim
FROM ${MAIN_BASE} AS builder

WORKDIR /app
ARG OFFLINE=0
RUN if [ "$OFFLINE" != 1 ]; then apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*; fi
ARG NPM_REGISTRY=""
COPY package.json package-lock.json* ./
RUN if [ "$OFFLINE" = 1 ]; then test -d node_modules; else \
    if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi \
  && npm install --no-audit --no-fund; fi
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:24.22.1-bookworm-slim AS runtime

WORKDIR /app
ENV NODE_ENV=production \
    WIKI_HOST=0.0.0.0 \
    WIKI_PORT=8113 \
    WIKI_STORAGE=sqlite \
    WIKI_DB=/data/wiki.db \
    WIKI_AUTH_MODE=gate

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY static ./static

RUN mkdir -p /data && chown -R node:node /app /data
USER node

EXPOSE 8113
HEALTHCHECK --interval=2s --timeout=2s --start-period=2s --retries=15 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.WIKI_PORT || 8113) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/index.js"]
