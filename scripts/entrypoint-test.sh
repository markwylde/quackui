#!/usr/bin/env bash
# Checks the API entrypoint's storage handling against real bind mounts: run-user selection,
# private (0700) data folders, untouched neighbours, symlinked samples directories, and the PDF
# renderer's shared token file (owner, group, mode, rotation, and a renderer started first).
# RENDERER_IMAGE=<tag> reuses a built renderer image instead of building docker/renderer.Dockerfile.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
IMAGE=quackui-entrypoint-test
TMP="$(mktemp -d "${TMPDIR:-/tmp}/quackui-entrypoint.XXXXXX")"
as_root() { docker run --rm -v "$TMP":/t oven/bun:1-debian "$@"; }
NET="quackui-entrypoint-test-$$"
VOL="quackui-entrypoint-test-token-$$"
RENDERER="quackui-entrypoint-test-renderer-$$"
cleanup() {
  docker rm -f "$RENDERER" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  docker volume rm "$VOL" >/dev/null 2>&1 || true
  as_root rm -rf /t/case-a /t/case-c /t/case-d /t/case-e /t/token-e /t/token-f /t/outside >/dev/null 2>&1 || true
  rmdir "$TMP" 2>/dev/null || true
}
trap cleanup EXIT

docker build -q -f docker/api.Dockerfile -t "$IMAGE" . >/dev/null
if [ -z "${RENDERER_IMAGE:-}" ]; then
  RENDERER_IMAGE=quackui-entrypoint-test-renderer
  docker build -q -f docker/renderer.Dockerfile -t "$RENDERER_IMAGE" . >/dev/null
fi
probe='echo "uid=$(id -u)"; touch /data/samples/probe'
run() { docker run --rm "$@" "$IMAGE" sh -c "$probe"; }
pass=0
ok() { echo "ok - $1"; pass=$((pass + 1)); }
die() { echo "FAIL - $1" >&2; exit 1; }

# A: private folder owned by another user, with a neighbour file.
as_root sh -c 'mkdir -p /t/case-a && echo hi > /t/case-a/mine.txt && chown -R 4242:4242 /t/case-a && chmod 700 /t/case-a'
out="$(run -v "$TMP/case-a":/data)" || die "A: private folder should start"
[[ "$out" == *"uid=4242"* ]] || die "A: expected to run as the folder owner, got: $out"
owners="$(as_root stat -c '%u %n' /t/case-a/mine.txt /t/case-a/samples/probe)"
[[ "$owners" == *"4242 /t/case-a/mine.txt"* && "$owners" == *"4242 /t/case-a/samples/probe"* ]] || die "A: ownership: $owners"
ok "private 0700 folder: runs as its owner, neighbour untouched"

# A2: the aggregates and uploads directories are writable by the run user.
out="$(docker run --rm -v "$TMP/case-a":/data "$IMAGE" sh -c 'touch /aggregates/probe /uploads/probe && stat -c "%u" /aggregates/probe')" ||
  die "A2: aggregates directory should be writable"
[[ "$out" == *"4242"* ]] || die "A2: aggregate file owner: $out"
ok "aggregates directory writable by the run user"

# B: same folder, explicit uid that cannot traverse it -> clear error, nothing changed.
if out="$(run -e QUACKUI_UID=1000 -e QUACKUI_GID=1000 -v "$TMP/case-a":/data 2>&1)"; then die "B: should refuse"; fi
[[ "$out" == *"cannot reach"* ]] || die "B: unexpected message: $out"
[[ "$(as_root stat -c %u /t/case-a/mine.txt)" == 4242 ]] || die "B: neighbour ownership changed"
ok "explicit uid without access fails fast with guidance"

# C: Docker-created (root-owned) folder -> default 1000.
as_root mkdir -p /t/case-c
out="$(run -v "$TMP/case-c":/data)" || die "C: should start"
[[ "$out" == *"uid=1000"* ]] || die "C: expected uid 1000, got: $out"
ok "root-owned folder: runs as 1000"

# D: samples is a symlink to somewhere else -> refused, target untouched.
as_root sh -c 'mkdir -p /t/case-d /t/outside && echo keep > /t/outside/sentinel && chown 4242 /t/outside/sentinel && ln -s /data-outside /t/case-d/samples'
if out="$(run -v "$TMP/case-d":/data -v "$TMP/outside":/data-outside 2>&1)"; then die "D: should refuse"; fi
[[ "$out" == *"symbolic link"* ]] || die "D: unexpected message: $out"
[[ "$(as_root ls /t/outside)" == "sentinel" && "$(as_root stat -c %u /t/outside/sentinel)" == 4242 ]] || die "D: target changed"
ok "symlinked samples directory refused, target untouched"

# E: renderer token for a data folder owned by an unusual uid.
as_root sh -c 'mkdir -p /t/case-e /t/token-e && chown 4242:4343 /t/case-e'
token_probe='id -u; cat /run/quackui-renderer/token'
tok() { docker run --rm "$@" "$IMAGE" sh -c "$token_probe"; }
out="$(tok -v "$TMP/case-e":/data -v "$TMP/token-e":/run/quackui-renderer)" || die "E: should start"
first="$(printf '%s' "$out" | tail -1)"
[[ "$(printf '%s' "$out" | head -1)" == 4242 && "$first" =~ ^[0-9a-f]{64}$ ]] || die "E: API cannot read its token: $out"
perms="$(as_root stat -c '%u %g %a' /t/token-e/token /t/token-e)"
[[ "$perms" == $'4242 10001 440\n4242 10001 750' ]] || die "E: token owner/group/mode: $perms"
ok "token file: owned by the API's uid, renderer group 10001, mode 0440"

docker run --rm -u 10001:10001 -v "$TMP/token-e":/run/quackui-renderer:ro oven/bun:1-debian \
  cat /run/quackui-renderer/token >/dev/null || die "E: the renderer's group cannot read the token"
if docker run --rm -u 1000:1000 -v "$TMP/token-e":/run/quackui-renderer:ro oven/bun:1-debian \
  cat /run/quackui-renderer/token >/dev/null 2>&1; then die "E: another uid can read the token"; fi
ok "token readable by the renderer's group only"

again="$(tok -v "$TMP/case-e":/data -v "$TMP/token-e":/run/quackui-renderer | tail -1)"
[[ "$again" == "$first" ]] || die "E: a correct token was regenerated"
as_root chmod 0644 /t/token-e/token
rotated="$(tok -v "$TMP/case-e":/data -v "$TMP/token-e":/run/quackui-renderer | tail -1)"
[[ "$rotated" != "$first" && "$(as_root stat -c %a /t/token-e/token)" == 440 ]] || die "E: wrong mode not rotated"
ok "token kept across restarts, rotated when its mode is wrong"

as_root mkdir -p /t/token-f
tok -e QUACKUI_RENDERER_TOKEN=fixed -v "$TMP/case-e":/data -v "$TMP/token-f":/run/quackui-renderer \
  >/dev/null 2>&1 || true
[[ -z "$(as_root ls -A /t/token-f)" ]] || die "E: token file written although QUACKUI_RENDERER_TOKEN is set"
ok "no token file when QUACKUI_RENDERER_TOKEN is set"

# F: the renderer starts before the API: it refuses jobs until the token appears, then works.
docker network create --internal "$NET" >/dev/null
docker volume create "$VOL" >/dev/null
docker run -d --name "$RENDERER" --network "$NET" --network-alias renderer \
  -v "$VOL":/run/quackui-renderer:ro --read-only --tmpfs /tmp --cap-drop ALL \
  --security-opt no-new-privileges --security-opt seccomp="$ROOT/docker/renderer-seccomp.json" \
  --security-opt apparmor=unconfined "$RENDERER_IMAGE" >/dev/null
# Prints "<status> <error code>" for a POST /render with the given token and body.
call() {
  docker run --rm --network "$NET" oven/bun:1-debian bun -e "
    for (let i = 0; i < 60; i++) {
      try {
        const r = await fetch('http://renderer:3100/render', { method: 'POST',
          headers: { authorization: 'Bearer $1', 'content-type': 'application/json' }, body: '$2' });
        const b = await r.json().catch(() => ({}));
        console.log(r.status, b.error?.code ?? '');
        process.exit(0);
      } catch { await Bun.sleep(500); }
    }
    process.exit(1);"
}
out="$(call guess '{}')" || die "F: renderer did not answer"
[[ "$out" == "503 renderer_not_ready" ]] || die "F: expected 503 before the token exists, got: $out"
docker run --rm -v "$TMP/case-e":/data -v "$VOL":/run/quackui-renderer "$IMAGE" true >/dev/null 2>&1 \
  || die "F: API entrypoint failed"
token="$(docker run --rm -v "$VOL":/v oven/bun:1-debian cat /v/token)"
out="$(call guess '{}')"
[[ "$out" == "401 unauthorized" ]] || die "F: expected 401 for a wrong token, got: $out"
out="$(call "$token" '{}')"
# Past the token check: an empty body is a bad request, not a refusal.
[[ "$out" == "400 bad_request" ]] || die "F: expected the token to be accepted, got: $out"
ok "renderer started first refuses jobs, then accepts the token once the API writes it"

echo "ENTRYPOINT OK ($pass checks)"
