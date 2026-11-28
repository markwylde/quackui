#!/usr/bin/env bash
# Checks for the .husky/commit-msg hook.
set -euo pipefail
HOOK="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/.husky/commit-msg"
MSG="$(mktemp)"
trap 'rm -f "${MSG:?}"' EXIT
check() { # <ok|bad> <message>
  printf '%b\n' "$2" >"$MSG"
  if "$HOOK" "$MSG" 2>/dev/null; then got=ok; else got=bad; fi
  [ "$got" = "$1" ] || { echo "FAIL: expected $1, got $got: $2"; exit 1; }
}
check ok 'feat: add a thing'
check ok 'docs(openspec): archive a change (#1)'
check ok 'feat(api)!: drop a route\n\nBREAKING CHANGE: gone'
check ok '# a comment\n\nfix: after comments'
check ok "Merge branch 'main' into issue-1"
check ok 'Revert "feat: add a thing"'
check ok 'fixup! feat: add a thing'
check bad 'Add a thing'
check bad 'feature: add a thing'
check bad 'feat:no space'
check bad 'feat: '
check bad 'Feat: capitalised type'
check bad 'Add a thing\n\nfeat: only in the body'
echo "commit-msg checks passed"
