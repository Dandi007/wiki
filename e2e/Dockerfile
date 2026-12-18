# Pure black-box E2E runner for Dandi007/wiki (zero src/ present in runner).
ARG TEST_BASE=node:24.22.1-bookworm-slim
FROM ${TEST_BASE}

WORKDIR /e2e
ARG NPM_REGISTRY=""
ARG OFFLINE=0
COPY e2e/package.json e2e/package-lock.json* ./
RUN if [ "$OFFLINE" = 1 ]; then test -d node_modules; else \
    if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi \
  && npm install --no-audit --no-fund; fi

COPY e2e/tsconfig.json e2e/vitest.config.ts ./
COPY e2e/tests ./tests

ENV NODE_ENV=test

CMD ["npx", "vitest", "run"]
