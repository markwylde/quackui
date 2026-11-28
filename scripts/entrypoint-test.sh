#!/usr/bin/env bash
# Checks the API entrypoint's storage handling against real bind mounts: run-user selection,
# private (0700) data folders, untouched neighbours, and symlinked samples directories.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
IMAGE=quackui-entrypoint-test
TMP="$(mktemp -d "${TMPDIR:-/tmp}/quackui-entrypoint.XXXXXX")"
as_root() { docker run --rm -v "$TMP":/t oven/bun:1-debian "$@"; }
cleanup() { as_root rm -rf /t/case-a /t/case-c /t/case-d /t/outside >/dev/null 2>&1 || true; rmdir "$TMP" 2>/dev/null || true; }
trap cleanup EXIT

docker build -q -f docker/api.Dockerfile -t "$IMAGE" . >/dev/null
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

echo "ENTRYPOINT OK ($pass checks)"
