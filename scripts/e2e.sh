#!/usr/bin/env bash
# Browser end-to-end tests against a fresh, isolated Docker stack (own project, volumes, data dir
# and port). Screenshots land in e2e/screenshots. Extra args go to `playwright test`.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export COMPOSE_PROJECT_NAME=quackui-e2e
# The stack plus a stand-in identity provider and mail server for the tests.
export COMPOSE_FILE=docker-compose.yml:compose.e2e.yml
export E2E_OIDC_PORT="${E2E_OIDC_PORT:-18081}"
export E2E_MAIL_PORT="${E2E_MAIL_PORT:-18082}"
export QUACKUI_PORT="${E2E_PORT:-18080}"
export QUACKUI_DATA_PATH=./.e2e-data
export QUACKUI_SAMPLE_SCALE=small
PW_IMAGE=mcr.microsoft.com/playwright:v1.65.1-noble

cleanup() {
  if [ "${E2E_KEEP:-}" != "1" ]; then
    docker compose down -v --remove-orphans >/dev/null 2>&1 || true
    docker run --rm -v "$ROOT":/w oven/bun:1-debian rm -rf /w/.e2e-data
  fi
}
trap cleanup EXIT

"$ROOT/scripts/bun.sh" install --frozen-lockfile >/dev/null
docker compose down -v --remove-orphans >/dev/null 2>&1 || true
docker run --rm -v "$ROOT":/w oven/bun:1-debian rm -rf /w/.e2e-data
mkdir -p .e2e-data e2e/screenshots
docker compose up -d --build --wait

docker run --rm --network host --ipc host \
  -u "$(id -u):$(id -g)" -e HOME=/tmp \
  -e BASE_URL="http://localhost:${QUACKUI_PORT}" \
  -e MAIL_URL="http://localhost:${E2E_MAIL_PORT}" \
  -v "$ROOT":/w -w /w/e2e \
  "$PW_IMAGE" npx playwright test "$@"
