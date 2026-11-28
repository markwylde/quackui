#!/usr/bin/env bash
# Run Bun inside Docker with the repo mounted at /w, as the calling user.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# The container has no git, so husky cannot install itself there: point git at the tracked hooks.
if [ "${1:-}" = install ]; then
  git -C "$ROOT" config core.hooksPath .husky || true
fi
TTY=""; [ -t 0 ] && TTY="-it"
exec docker run --rm $TTY \
  -u "$(id -u):$(id -g)" \
  -e HOME=/tmp -e BUN_INSTALL_CACHE_DIR=/cache \
  -v quackui-bun-cache:/cache \
  -v "$ROOT":/w -w /w \
  ${BUN_DOCKER_ARGS:-} \
  oven/bun:1-debian bun "$@"
