#!/usr/bin/env bash
# End-to-end smoke test of the Docker stack: health, sample data, login, /me.
# SMOKE_PASSWORD is the admin's current password. If it must be changed (the default on a fresh
# stack), SMOKE_NEW_PASSWORD becomes the admin's real password; pass that as SMOKE_PASSWORD after.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
[ -f .env ] && set -a && . ./.env && set +a
PORT="${QUACKUI_PORT:-8080}"
PORT="${PORT##*:}" # QUACKUI_PORT may bind loopback (127.0.0.1:8080)
BASE="http://localhost:${PORT}"
EMAIL="${QUACKUI_ADMIN_EMAIL:-admin@quackui.local}"
PASSWORD="${SMOKE_PASSWORD:-${QUACKUI_ADMIN_PASSWORD:-quackui-admin}}"
SAMPLES="${QUACKUI_SAMPLES:-true}"
TIMEOUT="${SMOKE_TIMEOUT:-300}"

fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }
# A JSON string literal, for credentials (sed sees one line; passwords have no newlines).
json_string() { printf '"%s"' "$(printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/	/\\t/g')"; }
json_field() { sed -n "s/.*\"$1\":{\"status\":\"\([a-z]*\)\".*/\1/p"; }

echo "==> docker compose up -d --wait"
docker compose up -d --wait

echo "==> waiting for sample data (timeout ${TIMEOUT}s)"
deadline=$(( $(date +%s) + TIMEOUT ))
while :; do
  health="$(curl -fsS "$BASE/api/health" || true)"
  status="$(printf '%s' "$health" | json_field samples)"
  case "$status" in
    ready) echo "    samples ready"; break ;;
    disabled)
      [ "$SAMPLES" = "false" ] || fail "samples disabled but QUACKUI_SAMPLES=$SAMPLES"
      echo "    samples disabled"; break ;;
    failed) fail "sample generation failed: $health" ;;
  esac
  [ "$(date +%s)" -lt "$deadline" ] || fail "timed out waiting for samples (last: $health)"
  sleep 2
done

echo "==> login as $EMAIL"
jar="$(mktemp)"
trap 'rm -f "$jar"' EXIT
code="$(curl -sS -o /dev/null -w '%{http_code}' -c "$jar" -H "Origin: $BASE" -H 'Content-Type: application/json' \
  --data "{\"email\":$(json_string "$EMAIL"),\"password\":$(json_string "$PASSWORD")}" "$BASE/api/auth/login")"
[ "$code" = "200" ] || fail "login returned $code"

echo "==> GET /api/auth/me"
me="$(curl -fsS -b "$jar" "$BASE/api/auth/me")" || fail "/api/auth/me failed"
printf '%s' "$me" | grep -q "\"email\":\"$EMAIL\"" || fail "unexpected /me: $me"

if printf '%s' "$me" | grep -q '"mustChangePassword":true'; then
  echo "==> the required password change is enforced"
  code="$(curl -sS -o /dev/null -w '%{http_code}' -b "$jar" "$BASE/api/users")"
  [ "$code" = "403" ] || fail "restricted /api/users returned $code"
  [ -n "${SMOKE_NEW_PASSWORD:-}" ] || fail "$EMAIL must change its password. Set SMOKE_NEW_PASSWORD to \
change it for real (then pass it as SMOKE_PASSWORD), or change it in the browser and set SMOKE_PASSWORD."
  code="$(curl -sS -o /dev/null -w '%{http_code}' -b "$jar" -H "Origin: $BASE" -H 'Content-Type: application/json' \
    --data "{\"currentPassword\":$(json_string "$PASSWORD"),\"newPassword\":$(json_string "$SMOKE_NEW_PASSWORD")}" \
    "$BASE/api/auth/password")"
  [ "$code" = "200" ] || fail "password change returned $code"
  echo "    password changed; pass it as SMOKE_PASSWORD next time"
fi

echo "==> anonymous request is rejected"
code="$(curl -sS -o /dev/null -w '%{http_code}' "$BASE/api/users")"
[ "$code" = "401" ] || fail "anonymous /api/users returned $code"

echo "==> UI is served"
curl -fsS "$BASE/login" | grep -q '<div id="root">' || fail "UI not served"

echo "==> UI files are served compressed"
script="$(curl -fsS "$BASE/login" | grep -o '/assets/[^"]*\.js' | head -n 1 || true)"
[ -n "$script" ] || fail "no script in the page"
for encoding in br gzip; do
  headers="$(curl -fsS -o /dev/null -D - -H "Accept-Encoding: $encoding" "$BASE$script" | tr -d '\r' | tr '[:upper:]' '[:lower:]')"
  grep -qx "content-encoding: $encoding" <<<"$headers" || fail "$script not served as $encoding"
  grep -qx "vary: accept-encoding" <<<"$headers" || fail "$script served without Vary: Accept-Encoding"
done

if [ "$SAMPLES" != "false" ]; then
  echo "==> sample files exist"
  for f in retail.duckdb web_analytics.duckdb; do
    docker compose exec -T api test -s "/data/samples/$f" || fail "missing /data/samples/$f"
  done

  echo "==> sample sources are discovered and read"
  deadline=$(( $(date +%s) + TIMEOUT ))
  while :; do
    sources="$(curl -fsS -b "$jar" "$BASE/api/sources" || true)"
    ready="$(printf '%s' "$sources" | grep -o '"relativePath":"samples/[a-z_]*\.duckdb"[^}]*"status":"ready"' | wc -l || true)"
    [ "$ready" -ge 2 ] && { echo "    retail and web_analytics ready"; break; }
    [ "$(date +%s)" -lt "$deadline" ] || fail "sample sources not ready: $sources"
    sleep 2
  done

  echo "==> a retail model answers a query"
  retail_id="$(printf '%s' "$sources" | grep -o '"id":"[0-9a-f-]*","name":"retail.duckdb"' | head -1 | cut -d'"' -f4)"
  [ -n "$retail_id" ] || fail "retail source id not found"
  draft="$(curl -fsS -b "$jar" -H "Origin: $BASE" -H 'Content-Type: application/json' \
    --data "{\"sources\":[{\"sourceId\":\"$retail_id\"}]}" "$BASE/api/models/draft")" || fail "draft failed"
  reviewed="$(printf '%s' "$draft" | sed 's/"reviewed":false/"reviewed":true/g')"
  body="{\"name\":\"Smoke $(date +%s)\",${reviewed#\{}"
  model="$(curl -fsS -b "$jar" -H "Origin: $BASE" -H 'Content-Type: application/json' \
    --data "$body" "$BASE/api/models")" || fail "model save failed"
  model_id="$(printf '%s' "$model" | grep -o '"model":{"id":"[0-9a-f-]*"' | cut -d'"' -f6)"
  result="$(curl -fsS -b "$jar" -H "Origin: $BASE" -H 'Content-Type: application/json' \
    --data '{"spec":{"dimensions":["d:retail.main.dim_date.year"],"measures":["m:retail.main.sales.net_amount.sum"]}}' \
    "$BASE/api/models/$model_id/query")" || fail "query failed"
  printf '%s' "$result" | grep -q '"rowCount":3' || fail "unexpected query result: $result"
  echo "    net amount by year: 3 rows"

  echo "==> a report is saved, read back and deleted"
  report="$(curl -fsS -b "$jar" -H "Origin: $BASE" -H 'Content-Type: application/json' \
    --data "{\"name\":\"Smoke report $(date +%s)\",\"modelId\":\"$model_id\",\"definition\":{\"blocks\":[{\"id\":\"b1\",\"type\":\"table\",\"columns\":[\"d:retail.main.dim_date.year\",\"m:retail.main.sales.net_amount.sum\"]}]}}" \
    "$BASE/api/reports")" || fail "report create failed"
  report_id="$(printf '%s' "$report" | grep -o '"report":{"id":"[0-9a-f-]*"' | cut -d'"' -f6)"
  [ -n "$report_id" ] || fail "report id not found: $report"
  curl -fsS -b "$jar" "$BASE/api/reports/$report_id" | grep -q '"columns":\[{"field":"d:retail.main.dim_date.year"' \
    || fail "report read failed"
  echo "==> a manual run of the report succeeds"
  run="$(curl -fsS -b "$jar" -H "Origin: $BASE" -H 'Content-Type: application/json' --data '{}' \
    "$BASE/api/reports/$report_id/runs")" || fail "run start failed"
  run_id="$(printf '%s' "$run" | grep -o '"run":{"id":"[0-9a-f-]*"' | cut -d'"' -f6)"
  [ -n "$run_id" ] || fail "run id not found: $run"
  deadline=$(( $(date +%s) + 60 ))
  while :; do
    run="$(curl -fsS -b "$jar" "$BASE/api/runs/$run_id")" || fail "run read failed"
    st="$(printf '%s' "$run" | grep -o '"status":"[a-z]*"' | head -1 | cut -d'"' -f4)"
    case "$st" in
      succeeded) break ;;
      queued|running) ;;
      *) fail "run ended $st: $run" ;;
    esac
    [ "$(date +%s)" -lt "$deadline" ] || fail "run did not finish: $run"
    sleep 1
  done
  curl -fsS -b "$jar" "$BASE/api/runs/$run_id/results" | grep -q '"rowCount":3' || fail "run results missing"
  echo "    run succeeded with its results kept"
  code="$(curl -sS -o /dev/null -w '%{http_code}' -b "$jar" -H "Origin: $BASE" -X DELETE "$BASE/api/models/$model_id")"
  [ "$code" = "409" ] || fail "model in use was deletable ($code)"
  curl -fsS -o /dev/null -b "$jar" -H "Origin: $BASE" -X DELETE "$BASE/api/reports/$report_id" || fail "report delete failed"
  curl -fsS -o /dev/null -b "$jar" -H "Origin: $BASE" -X DELETE "$BASE/api/models/$model_id" || fail "model delete failed"
  echo "    report round-trip OK; its model was protected while in use"
fi
echo "SMOKE OK"
