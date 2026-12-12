# Pure black-box E2E runner for Dandi007/wiki (zero src/ present in runner).
FROM node:24.22.1-bookworm-slim

WORKDIR /e2e
ARG NPM_REGISTRY=""
COPY e2e/package.json e2e/package-lock.json* ./
RUN if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi \
  && npm install --no-audit --no-fund

COPY e2e/tsconfig.json e2e/vitest.config.ts ./
COPY e2e/tests ./tests

ENV NODE_ENV=test

CMD ["npx", "vitest", "run"]
