# Tasks

## 1. Monorepo scaffold and DuckDB spike

- [x] 1.1 Create root `package.json` with Bun workspaces (`apps/*`, `packages/*`), extend `.gitignore`, add `.dockerignore`, `.editorconfig`, `packages/config` (tsconfig base, biome.json) and `AGENTS.md` (layout, Docker-only toolchain, test/lint commands, OpenSpec workflow); verify `docker run --rm -v $PWD:/w -w /w oven/bun:1-debian bun install` produces `bun.lock` with no errors
- [x] 1.2 Create workspace packages `apps/api`, `apps/web`, `packages/shared`, `packages/seed` with `package.json` (`@quackui/*` names, `workspace:*` links), tsconfigs and `typecheck`/`test`/`lint` scripts; verify `bun run --filter '*' typecheck` passes in the Bun container
- [x] 1.3 Spike `@duckdb/node-api` under Bun in `oven/bun:1-debian`: create a file DB, run DDL with `COMMENT ON` and a FOREIGN KEY, append 100k rows via the appender, query `duckdb_constraints()`, open the file `READ_ONLY` from a second connection; verify with a `bun test` in `packages/seed` and record the outcome (or switch to the Node-worker fallback in design.md) before continuing

## 2. Docker and compose

- [x] 2.1 Write `docker/api.Dockerfile` and `docker/web.Dockerfile` (multi-stage, `oven/bun:1-debian`, frozen lockfile); api entrypoint creates and chowns only `/data/samples` and `/uploads` to `QUACKUI_UID`/`QUACKUI_GID` then drops privileges with `setpriv`; web runs as non-root; verify both images build with `docker compose build` and `docker compose run --rm api id` shows the unprivileged uid
- [x] 2.2 Write `docker-compose.yml` (postgres 17 with healthcheck + `pgdata` volume, api with `./data:/data` and `uploads:/uploads` + healthcheck, web publishing `${QUACKUI_PORT:-8080}`, `depends_on: condition: service_healthy`) and `.env.example` documenting every variable; verify `docker compose config` is valid and lists the expected services, volumes and defaults
- [x] 2.3 Write `compose.dev.yml` (source bind mounts, `bun --watch` api, Vite dev server with proxy headers matching production, api port published) and `compose.test.yml` (`api-test` service running `bun test` against postgres); verify editing an API file triggers a reload in `docker compose -f docker-compose.yml -f compose.dev.yml up`
- [x] 2.4 Verify storage permissions: with `./data` absent, and again with `./data` owned by a uid other than 1000 containing a file, start the stack; confirm samples generate and the pre-existing file keeps its owner

## 3. API foundation

- [x] 3.1 Implement config loading in `apps/api/src/config.ts` (env vars with defaults, zod-validated, fail fast with a clear message on invalid values); verify unit tests cover defaults and an invalid value
- [x] 3.2 Implement the `Bun.sql` connection and the migration runner (ordered `migrations/NNNN_*.sql`, `pg_advisory_xact_lock`, `schema_migrations` table); verify integration tests: empty DB gets all migrations, rerun applies none, two concurrent runners apply each migration once
- [x] 3.3 Implement the `Bun.serve` routes setup and `handler()` wrapper (JSON errors, zod validation, request logging) and `GET /api/health` reporting db and samples status; verify integration tests for 200 when healthy and 503 when the db is stopped
- [x] 3.4 Wire pg-boss with the `Bun.sql`-backed `db` adapter (fallback to bundled `pg` if incompatible), start/stop with the server, and register the hourly cleanup schedule (expired sessions, `login_attempts` older than 24 h); verify an integration test that runs the cleanup job and asserts expired sessions and old attempts are removed while current ones remain

## 4. User auth

- [x] 4.1 Add migration for `users` (with `auth_epoch`), `sessions` (with `auth_epoch`), `login_attempts` (citext email, role enum); verify migration applies cleanly in the integration suite
- [x] 4.2 Implement password hashing (`Bun.password`, argon2id, min length 8), session token creation/hashing, session lookup that rejects mismatched `auth_epoch`, cookie set/clear with `HttpOnly`/`SameSite=Lax`/`Secure` when the public origin is https, sliding expiry (14 days, `last_seen_at` throttled to 5 min); verify unit tests for each, including expired-session and stale-epoch rejection
- [x] 4.3 Implement bootstrap admin creation under the advisory lock (only when no users; default password `quackui-admin`; `must_change_password` when default); verify integration tests for first boot and for restart with changed env leaving users untouched
- [x] 4.4 Implement public-origin and client-IP resolution (`QUACKUI_PUBLIC_URL` else forwarded proto/host; IP from proxy `X-Forwarded-For`); verify unit tests for https public URL, forwarded headers, and missing headers
- [x] 4.5 Implement `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `POST /api/auth/password` with generic 401 errors, disabled-user rejection, password change incrementing `auth_epoch` and clearing `must_change_password`, and rate limiting (10 failures / 15 min per normalised email, 50 per IP → 429, counted atomically); verify integration tests for every login, password and rate-limit scenario in `specs/user-auth`, including email and IP limits independently
- [x] 4.6 Implement session/role/CSRF enforcement in `handler()` (401 anonymous, 403 insufficient role, 403 when Origin is missing, `null`, foreign or scheme-mismatched on mutating methods); verify integration tests for each case
- [x] 4.7 Implement admin user endpoints (list, create, change role, disable/enable, reset password) with 409 on duplicate email, last-admin protection serialised by an advisory transaction lock, and `auth_epoch` increments on disable/reset; verify integration tests for each scenario plus concurrent mutual demotion (exactly one succeeds) and login racing a reset (resulting session rejected)
- [x] 4.8 Add shared zod contracts for auth and user endpoints in `packages/shared` and use them in the API; verify `typecheck` passes for api and web

## 5. Sample data

- [x] 5.1 Implement the seeded PRNG (splitmix64/xoshiro, per-table streams) and distribution helpers (Zipf, seasonal/weekday multipliers, weighted choice); verify unit tests for reproducible sequences and distribution sanity
- [x] 5.2 Implement the retail generator (fixed range 2023-01-01..2025-12-31): dims (`dim_date`, `dim_customer`, `dim_product`, `dim_store`, `dim_promotion`) and facts (`sales`, `returns` with `sales_line_id`, weekly Sunday `inventory_snapshots`) with FKs, comments on every table and column, hierarchies and edge-case columns per spec; verify tests at `small` scale for: FKs declared, all tables/columns commented, weekly inventory grain, returns-to-sales consistency, December ≥ 125% of monthly average, top-20% products ≥ 60% of units, promotion lift ≥ 15%, category return-rate spread ≥ 2×, row counts within scale bounds
- [x] 5.3 Implement the `web_analytics` generator (`sessions`, `page_events`, no foreign keys, customer/product keys and dates drawn from retail); verify a test that no foreign keys are declared, every non-null customer and product key exists in retail, and all dates are within the retail range
- [x] 5.4 Implement the runner: lock file with stale detection, leftover `*.tmp-*` cleanup, unique tmp names, publish-then-manifest ordering, current check (version, scale, files and sizes), `QUACKUI_SAMPLES` / `QUACKUI_SAMPLE_SCALE`, CLI entry (`bun run --filter @quackui/seed generate`); verify tests that: a second run rewrites nothing; version or scale change regenerates the set; a deleted file triggers regeneration; disabled mode writes nothing; two concurrent runners publish one generation; a run killed mid-write leaves a consistent result after the next run; generating twice yields identical per-table row checksums
- [x] 5.5 Run generation in a `Worker` from the API after it starts listening and expose status (`disabled|generating|ready|failed`) in `/api/health`; verify `/api/health` reports `generating` then `ready`, `disabled` when opted out, and login works while generating
- [x] 5.6 Measure `medium` generation time in the API container limited to 4 CPUs / 4 GB (`docker run --cpus 4 --memory 4g`) and document results in `packages/seed/README.md` (schema diagram, columns, edge cases, how to regenerate); verify it is under 60 s, otherwise stop and raise it rather than reducing volumes below the spec bounds

## 6. Web app

- [x] 6.1 Scaffold Vite + React 19 + TS in `apps/web` with Tailwind v4, shadcn/ui, React Router, TanStack Query, and a typed API client using `packages/shared` schemas; verify `vite build` succeeds
- [x] 6.2 Implement `apps/web/server.ts` (Bun.serve: static files, SPA fallback, streaming `/api/*` proxy that overwrites `X-Forwarded-For` with the observed client address and sets `X-Forwarded-Proto`/`X-Forwarded-Host`); verify `bun test` covers static serving, fallback, pass-through of status/headers/body, and that a client-supplied `X-Forwarded-For` is replaced
- [x] 6.3 Build login page, sign-in gate with return-to-requested-page, 401 redirect, logout, and default-password banner; verify component tests (bun test + happy-dom + Testing Library) for redirect and return path
- [x] 6.4 Build app shell with navigation (Sources, Models, Reports, Runs, Admin for admins only, not-authorised page for `/admin` otherwise, coming-soon empty states), account menu with change-password form, and sample-data status indicator; verify component tests for admin vs viewer navigation and the wrong-current-password inline error
- [x] 6.5 Build Admin > Users (list, create, change role, disable/enable, reset password) with server errors (409 duplicate, last-admin) surfaced inline; verify component tests for the inline errors and an end-to-end check in the running stack

## 7. Docs and integration

- [x] 7.1 Write root `README.md` (what QuackUI is, `git clone` + `docker compose up -d`, default login `admin@quackui.local` / `quackui-admin` and how to change it, env vars incl. `QUACKUI_PUBLIC_URL` behind TLS proxies, dev and test workflows, repo layout, what `down -v` does and does not delete); verify by following it on a clean clone
- [x] 7.2 Write `scripts/smoke.sh` (`docker compose up -d --wait`, poll `/api/health` with a 5-minute bound until samples are `ready` or fail fast on `failed`, accept `disabled` when opted out, log in as bootstrap admin with a matching `Origin` header, call `/api/auth/me`, confirm `/data/samples/*.duckdb` exist when enabled); verify it passes from a clean clone with no `.env`
- [x] 7.3 Verify persistence: create a user and place a file in `/uploads`, run `docker compose down && docker compose up -d`, confirm the user can still log in, the upload is present, and samples were not regenerated

## 8. Code review fixes

- [x] 8.1 Serialise self-service password change with admin reset/disable (verify and update under the user row lock, recheck the session epoch); verify deterministic reset-versus-change and concurrent-change tests
- [x] 8.2 Re-issue the session cookie whenever `last_seen_at` is refreshed; verify a test that activity returns a fresh 14-day cookie
- [x] 8.3 Make the Vite dev proxy drop client forwarding headers and set them from the connection (shared with `server.ts`); verify a test through the real Vite proxy with spoofed headers
- [x] 8.4 Hold a Postgres advisory lock for API sample generation and ignore stale `.lock` files under it; reject a symlinked samples directory; verify seed and API tests for a recreated container's lock and a symlinked root
- [x] 8.5 Default the API run user to the owner of `/data`, check access before dropping root and refuse a symlinked `/data/samples`; verify `scripts/entrypoint-test.sh` (private 0700 folder, explicit uid without access, root-owned folder, symlink)
