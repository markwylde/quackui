#!/usr/bin/env bash
# Run all test suites in Docker against a throwaway Postgres. Extra args are passed to the
# test command, e.g. `scripts/test.sh bun test --cwd apps/api`.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export HOST_UID="$(id -u)" HOST_GID="$(id -g)"
"$ROOT/scripts/bun.sh" install --frozen-lockfile >/dev/null
# DuckDB's postgres extension, into the repo's .duckdb-extensions/ (skipped when present).
"$ROOT/scripts/bun.sh" packages/catalog/scripts/install-extensions.ts >/dev/null
status=0
docker compose -f compose.test.yml run --rm test "$@" || status=$?
docker compose -f compose.test.yml down -v --remove-orphans >/dev/null 2>&1 || true
exit $status
