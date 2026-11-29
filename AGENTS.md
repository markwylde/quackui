# AGENTS.md

Guidance for humans and coding agents working on QuackUI.

## What this is

QuackUI is a self-hosted report builder on DuckDB. Users build semantic models over DuckDB files, then drag fields onto a canvas to make tables, crosstabs and charts.

## Layout

```
apps/api         Bun.serve HTTP API (auth, migrations, pg-boss, sample bootstrap)
apps/web         Vite + React SPA, plus server.ts (Bun static server + /api proxy)
apps/renderer    internal PDF renderer: headless Chromium drawing apps/web's render.html
packages/shared  zod schemas and types for API contracts (used by api and web)
packages/catalog DuckDB discovery, introspection, fingerprints, model inference and validation
packages/query   query spec → multi-pass DuckDB SQL (pure; executed by apps/api/src/query)
packages/report  report blocks → query specs, validation, drill, pivot and chart shaping (pure; api + web)
packages/export  export documents and CSV/XLSX writers (pure; used by apps/api)
packages/seed    deterministic DuckDB sample generators (library + CLI)
packages/config  shared tsconfig base
docker/          Dockerfiles and entrypoints
e2e/             Playwright browser tests (Docker only; never run on the host)
openspec/        specs and changes (spec-driven workflow)
```

Packages are consumed as TypeScript source via `workspace:*`; there is no build step for libraries.

## Toolchain: Docker only

Do not assume Bun is installed on the host. Run everything through Docker:

```sh
# one-off commands in the repo
scripts/bun.sh install
scripts/bun.sh run typecheck
scripts/bun.sh run lint

# whole stack
docker compose up -d --build
SMOKE_NEW_PASSWORD=... scripts/smoke.sh   # fresh stack: changes the default admin password; later SMOKE_PASSWORD=...
scripts/e2e.sh               # Playwright in Docker against an isolated stack
scripts/entrypoint-test.sh   # API entrypoint storage/permission checks

# dev stack with hot reload (Vite on :8080, API on :3000)
docker compose -f docker-compose.yml -f compose.dev.yml up

# tests (unit + integration against a throwaway Postgres)
scripts/test.sh
scripts/test.sh bun test --cwd apps/api   # one package
```

`scripts/bun.sh` runs `oven/bun:1-debian` with the repo mounted and your uid, so files are not root-owned.

## Conventions

- TypeScript strict everywhere; prefer Bun built-ins (`Bun.serve`, `Bun.sql`, `Bun.password`, `bun test`, `Worker`) over third-party equivalents.
- API handlers go through `handler()` in `apps/api/src/http.ts` (auth, role, CSRF, zod validation, error mapping). Never hand-roll those per route.
- Request/response shapes live in `packages/shared`; the web app and API both import them.
- Database changes are new files in `apps/api/migrations/NNNN_name.sql`. Never edit an applied migration.
- Every behaviour change lands with tests in the same change. Integration tests use a real Postgres (`compose.test.yml`).
- Format and lint with Biome (`scripts/bun.sh run lint`).
- Always write commit subjects and PR titles (the squash-merge subject) in semantic-release format, `<type>(optional-scope): <description>`, with type `feat`, `fix`, `perf`, `docs`, `refactor`, `test`, `build`, `ci`, `chore`, `style` or `revert`. Mark breaking changes with `!` or a `BREAKING CHANGE:` footer. The husky `commit-msg` hook enforces this (`scripts/bun.sh install` enables it); never bypass it with `--no-verify`.

## Releases

Run the **Trigger Release** workflow on `main` (`gh workflow run release.yml`). It runs CI, picks the next version from commit subjects with semantic-release (`.releaserc.json`: breaking → major, `feat` → minor, everything else → patch), creates the tag and GitHub release, then pushes `quackui-api`, `quackui-web` and `quackui-renderer` to Docker Hub. Versions live in git tags only; do not bump `package.json`.

## OpenSpec workflow

Changes live in `openspec/changes/<name>/` (proposal, design, specs, tasks). Implement against the specs; tick tasks in `tasks.md` as they are completed; do not change specified behaviour without updating the change first.
