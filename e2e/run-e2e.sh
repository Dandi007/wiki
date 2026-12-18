#!/usr/bin/env bash
set -euo pipefail

# Pure-Docker isolated dual-driver E2E orchestrator for Dandi007/wiki.
# Usage: bash e2e/run-e2e.sh [all|sqlite|postgres|restart]

MODE="${1:-all}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="${REPO_ROOT}/e2e/docker-compose.e2e.yml"
RUN_ID="$(date +%Y%m%d-%H%M%S)-$$-$RANDOM"
PROJECT_BASE="wiki-e2e-${RUN_ID}"
SERVER_IMAGE="wiki-server:e2e-${RUN_ID}"
E2E_IMAGE="wiki-e2e-runner:e2e-${RUN_ID}"
E2E_OUT_BASE="${E2E_OUT:-/tmp/wiki-e2e}"
mkdir -p "${E2E_OUT_BASE}"
RUN_OUT="$(mktemp -d "${E2E_OUT_BASE%/}/run-${RUN_ID}-XXXXXX")"

ACTIVE_PROJECTS=()

cleanup() {
  local exit_code=$?
  for proj in "${ACTIVE_PROJECTS[@]:-}"; do
    if [[ -n "${proj}" ]]; then
      if [[ "${exit_code}" -ne 0 ]]; then
        docker compose -p "${proj}" -f "${COMPOSE_FILE}" logs --no-color > "${RUN_OUT}/${proj}.logs.txt" 2>&1 || true
      fi
      docker compose -p "${proj}" -f "${COMPOSE_FILE}" --profile runner down -v --remove-orphans >/dev/null 2>&1 || true
    fi
  done
  docker image rm -f "${E2E_IMAGE}" "${SERVER_IMAGE}" >/dev/null 2>&1 || true
  if [[ "${exit_code}" -ne 0 ]]; then
    echo ""
    echo "[wiki-e2e] FAILED (exit=${exit_code}). Diagnostic logs saved to: ${RUN_OUT}"
  else
    rm -rf "${RUN_OUT}"
    echo ""
    echo "[wiki-e2e] ALL SELECTED PHASES PASSED (${MODE})."
  fi
  exit "${exit_code}"
}
trap cleanup EXIT

export WIKI_SERVER_IMAGE="${SERVER_IMAGE}"
export WIKI_E2E_IMAGE="${E2E_IMAGE}"
export E2E_PG_PASSWORD="${E2E_PG_PASSWORD:-$(node -e 'process.stdout.write(require("node:crypto").randomBytes(16).toString("hex"))')}"
export E2E_GATE_KEY="${E2E_GATE_KEY:-$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')}"

BUILD_ARGS=()
if [[ ${E2E_OFFLINE:-} == 1 ]]; then
  BUILD_ARGS+=(--network=none --pull=false --build-arg OFFLINE=1
    --build-arg MAIN_BASE=nucci/wiki-main:offline --build-arg TEST_BASE=nucci/wiki-tests:offline)
elif [[ -n "${NPM_REGISTRY:-}" ]]; then
  BUILD_ARGS+=(--build-arg "NPM_REGISTRY=${NPM_REGISTRY}")
fi
if [[ ${E2E_OFFLINE:-} != 1 && ( -n "${HTTP_PROXY:-}" || -n "${HTTPS_PROXY:-}" ) ]]; then
  BUILD_ARGS+=(--network=host)
  [[ -n "${HTTP_PROXY:-}" ]] && BUILD_ARGS+=(--build-arg "HTTP_PROXY=${HTTP_PROXY}")
  [[ -n "${HTTPS_PROXY:-}" ]] && BUILD_ARGS+=(--build-arg "HTTPS_PROXY=${HTTPS_PROXY}")
  [[ -n "${NO_PROXY:-}" ]] && BUILD_ARGS+=(--build-arg "NO_PROXY=${NO_PROXY}")
fi

echo "[wiki-e2e] Building production wiki image (${SERVER_IMAGE})..."
docker build "${BUILD_ARGS[@]}" -t "${SERVER_IMAGE}" -f "${REPO_ROOT}/Dockerfile" "${REPO_ROOT}"

echo "[wiki-e2e] Building pure black-box E2E runner (${E2E_IMAGE})..."
docker build "${BUILD_ARGS[@]}" -t "${E2E_IMAGE}" -f "${REPO_ROOT}/e2e/Dockerfile" "${REPO_ROOT}"

dc() {
  local proj="$1"
  shift
  docker compose -p "${proj}" -f "${COMPOSE_FILE}" "$@"
}

issue_token() {
  local proj="$1"
  shift
  dc "${proj}" exec -T wiki node dist/cli.js token issue "$@" | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0,"utf8")); process.stdout.write(d.token);'
}

run_driver_suite() {
  local storage="$1"
  local proj="${PROJECT_BASE}-${storage}"
  ACTIVE_PROJECTS+=("${proj}")
  export WIKI_STORAGE="${storage}"
  echo "[wiki-e2e] Starting isolated stack (${proj}, storage=${storage})..."
  dc "${proj}" up -d --wait wiki

  local tok_a_w tok_a_r tok_b_w tok_case
  tok_a_w="$(issue_token "${proj}" --tenant acme --actor agent:acme-w --scope write --namespaces wiki,wiki-ui)"
  tok_a_r="$(issue_token "${proj}" --tenant acme --actor agent:acme-r --scope read --namespaces wiki)"
  tok_b_w="$(issue_token "${proj}" --tenant beta --actor agent:beta-w --scope write --namespaces wiki,wiki-ui)"
  tok_case="$(issue_token "${proj}" --tenant acme --actor agent:case-only --scope write --namespaces case)"

  WIKI_STORAGE="${storage}" \
  WIKI_TOKEN_A_WRITE="${tok_a_w}" \
  WIKI_TOKEN_A_READ="${tok_a_r}" \
  WIKI_TOKEN_B_WRITE="${tok_b_w}" \
  WIKI_TOKEN_CASE_ONLY="${tok_case}" \
    dc "${proj}" run --rm e2e-runner npx vitest run \
      tests/01-mcp-and-rest-crud.e2e.ts \
      tests/02-multitenant-isolation.e2e.ts \
      tests/03-web-reader-security-and-favorites.e2e.ts
}

run_restart_and_migration() {
  local proj="${PROJECT_BASE}-restart-pg"
  ACTIVE_PROJECTS+=("${proj}")
  export WIKI_STORAGE="postgres"
  echo "[wiki-e2e] Starting isolated PostgreSQL 16 stack for restart + legacy migration (${proj})..."
  dc "${proj}" up -d --wait wiki

  local tok_a_w
  tok_a_w="$(issue_token "${proj}" --tenant acme --actor agent:acme-w --scope write --namespaces wiki,wiki-ui)"

  # Seed fixture NDJSON into /state and run migrate-legacy CLI inside wiki container
  WIKI_STORAGE="postgres" WIKI_TOKEN_A_WRITE="${tok_a_w}" WIKI_RESTART_PHASE="seed" \
    dc "${proj}" run --rm e2e-runner npx vitest run tests/04-restart-and-migration.e2e.ts

  echo "[wiki-e2e] Running wiki-cli migrate-legacy (--dry-run + real import) inside wiki container..."
  dc "${proj}" exec -T wiki node dist/cli.js migrate-legacy \
    --input /state/legacy-wiki.ndjson --tenant acme --dry-run
  dc "${proj}" exec -T wiki node dist/cli.js migrate-legacy \
    --input /state/legacy-wiki.ndjson --tenant acme

  echo "[wiki-e2e] Executing REAL 'docker compose restart postgres wiki'..."
  dc "${proj}" restart postgres
  dc "${proj}" up -d --wait postgres
  dc "${proj}" restart wiki
  dc "${proj}" up -d --wait wiki

  WIKI_STORAGE="postgres" WIKI_TOKEN_A_WRITE="${tok_a_w}" WIKI_RESTART_PHASE="verify" \
    dc "${proj}" run --rm e2e-runner npx vitest run tests/04-restart-and-migration.e2e.ts
}

case "${MODE}" in
  sqlite)
    run_driver_suite "sqlite"
    ;;
  postgres)
    run_driver_suite "postgres"
    ;;
  restart)
    run_restart_and_migration
    ;;
  all)
    run_driver_suite "sqlite"
    run_driver_suite "postgres"
    run_restart_and_migration
    ;;
  *)
    echo "Unknown mode: ${MODE}" >&2
    exit 2
    ;;
esac
