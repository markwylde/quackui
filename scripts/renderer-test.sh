#!/usr/bin/env bash
# PDF renderer checks that need Chromium, run inside the renderer image with the Compose service's
# security settings: the bun tests in apps/renderer/test (Chromium ones included), then the
# Compose service itself (non-root, sandbox on, no published port, no data mounts, internal network).
# Extra args go to `bun test`. RENDERER_SKIP_BUILD=1 uses the quackui-renderer image as built.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
PROJECT="quackui-renderer-test-$$"
cleanup() { docker compose -p "$PROJECT" down -v --remove-orphans >/dev/null 2>&1 || true; }
trap cleanup EXIT
fail() { echo "RENDERER FAIL: $*" >&2; exit 1; }

if [ "${RENDERER_SKIP_BUILD:-}" != "1" ]; then
  echo "==> building the renderer image (docker compose build renderer)"
  docker compose -p "$PROJECT" build -q renderer
fi
IMAGE=quackui-renderer
SECURITY=(--user 10001:10001 --read-only --tmpfs /tmp --shm-size 256m --cap-drop ALL
  --security-opt no-new-privileges --security-opt "seccomp=$ROOT/docker/renderer-seccomp.json"
  --security-opt apparmor=unconfined)

echo "==> bun test in the renderer image"
docker run --rm "${SECURITY[@]}" -e QUACKUI_RENDERER_IMAGE_TESTS=1 \
  "$IMAGE" bun test "$@"

echo "==> the Compose service"
# Only the renderer service is started (no API, no database).
docker compose -p "$PROJECT" up -d --no-build --no-deps --wait renderer
cid="$(docker compose -p "$PROJECT" ps -q renderer)"
[ -n "$cid" ] || fail "renderer did not start"

inspect() { docker inspect -f "$1" "$cid"; }
[ "$(inspect '{{.Config.User}}')" = "10001:10001" ] || fail "user: $(inspect '{{.Config.User}}')"
[ "$(inspect '{{json .HostConfig.PortBindings}}')" = "{}" ] || fail "published ports: $(inspect '{{json .HostConfig.PortBindings}}')"
mounts="$(inspect '{{range .Mounts}}{{.Destination}}:{{.RW}} {{end}}')"
[ "$mounts" = "/run/quackui-renderer:false " ] || fail "mounts: $mounts"
env="$(inspect '{{range .Config.Env}}{{.}} {{end}}')"
[[ "$env" != *DATABASE_URL* && "$env" != *ADMIN_PASSWORD* && "$env" != *OIDC* ]] || fail "env: $env"
[ "$(inspect '{{.HostConfig.ReadonlyRootfs}}')" = "true" ] || fail "root filesystem is writable"
[ "$(inspect '{{.HostConfig.Memory}}')" != "0" ] || fail "no memory limit"
[ "$(inspect '{{.HostConfig.RestartPolicy.Name}}')" = "unless-stopped" ] || fail "restart policy"
for net in $(inspect '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}'); do
  [ "$(docker network inspect -f '{{.Internal}}' "$net")" = "true" ] || fail "network $net is not internal"
done
echo "    non-root, no published port, token volume read-only only, internal network, memory limit"

docker compose -p "$PROJECT" exec -T renderer bun -e '
  import puppeteer from "puppeteer-core";
  const b = await puppeteer.launch({ executablePath: "/usr/bin/chromium", pipe: true });
  const p = await b.newPage();
  await p.goto("chrome://sandbox");
  await p.waitForFunction(() => document.body.innerText.includes("sandboxed"));
  const text = await p.evaluate(() => document.body.innerText);
  await b.close();
  console.log(text.split("\n").filter((l) => /Layer 1|namespaces|Seccomp-BPF sandbox\t|sandboxed/.test(l)).join("\n"));
  process.exit(text.includes("You are adequately sandboxed.") ? 0 : 1);
' || fail "Chromium reports it is not sandboxed"
echo "RENDERER OK"
