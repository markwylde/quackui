# Design

## Context

Greenfield repository: only OpenSpec scaffolding exists. Bun is not installed on the development host, so every build, test and run path must work through Docker. Later changes (sources, models, query engine, report builder, runs) build directly on the layout, API conventions, auth and sample data chosen here, so these decisions are made with them in mind. Requirements are in `specs/deployment`, `specs/user-auth` and `specs/sample-data`.

## Goals / Non-Goals

**Goals:**
- A layout where the domain logic for later changes (`catalog`, `query`) lives in framework-free packages that the API and tests can import.
- Prefer Bun built-ins (`Bun.serve` routes, `Bun.sql`, `Bun.password`, `bun test`, workers, `Bun.file`) over third-party equivalents.
- Fast inner loop with hot reload inside Docker.

**Non-Goals:**
- HTTPS termination, OIDC/SSO, multi-tenant workspaces.
- Horizontal scaling beyond "migrations and pg-boss are safe with more than one API instance".
- Any DuckDB querying beyond what the sample generator needs.

## Decisions

### Repository layout
```
apps/
  api/        Bun.serve HTTP API, migrations, pg-boss, sample bootstrap
  web/        Vite + React SPA; tiny Bun server for prod (static + /api proxy)
packages/
  shared/     zod schemas + inferred types for API contracts (used by api and web)
  seed/       deterministic DuckDB sample generators (library + CLI)
  config/     tsconfig bases, biome config
docker/       Dockerfiles
docker-compose.yml        production-like default
compose.dev.yml           override: source mounts, bun --watch, vite dev server
```
Bun workspaces (`"workspaces": ["apps/*", "packages/*"]`) with `workspace:*` dependencies; packages are consumed as TypeScript source (no build step), and Bun and Vite transpile them. Later changes add `packages/catalog` and `packages/query` alongside.

*Alternatives:* Turborepo/Nx add caching we don't need yet; with Bun workspaces alone, `bun run --filter` covers multi-package scripts.

### API server: `Bun.serve` routes, no framework
Use the `routes` object of `Bun.serve` (with path params and per-method handlers), plus a small `handler()` wrapper that does session lookup, role checks, the CSRF Origin check, zod body validation (schemas from `packages/shared`), and error-to-JSON mapping. All endpoints live under `/api`.

*Alternatives:* Hono or Elysia would add routing sugar but duplicate what `Bun.serve` now does natively. The wrapper is around 100 lines and keeps the API framework-free.

### Postgres access: `Bun.sql`
Use Bun's built-in Postgres client for all application queries (tagged templates, so queries are parameterised by default). pg-boss (v12) is given its built-in `fromBunSql(sql)` adapter, giving one driver and one pool. If that ever proves incompatible, fall back to letting it use its bundled `pg` client (separate pool). That changes no external behaviour.

### Migrations
Plain ordered SQL files in `apps/api/migrations/NNNN_name.sql`, applied by a small runner at startup inside a transaction holding `pg_advisory_xact_lock`, with applied files recorded in `schema_migrations`. This satisfies the exactly-once requirement with concurrent instances. pg-boss manages its own `pgboss` schema.

Tables in this change:
- `users`: id uuid, email citext unique, display_name, role enum, password_hash, disabled_at, must_change_password, `auth_epoch` int, timestamps.
- `sessions`: id = sha256(token), user_id, `auth_epoch`, created_at, last_seen_at, user_agent, ip.
- `login_attempts`: key (`email:<normalised>` or `ip:<addr>`), attempted_at, with an index on (key, attempted_at). Used for rate limiting, so the limits hold across API instances. Counting and inserting happen in one statement so concurrent attempts are all counted. Rows older than 24 hours are deleted by the hourly cleanup job.

### Auth mechanics
- Hash passwords with `Bun.password.hash(pw, { algorithm: "argon2id" })` and check them with `Bun.password.verify`.
- **Session tokens:** 32 random bytes, base64url-encoded, sent in the `quackui_session` cookie. Only the token's sha256 is stored, so a database leak does not yield usable sessions.
- **Sliding expiry:** `last_seen_at` is updated at most once every 5 minutes per session to avoid a write on every request. Expired sessions are deleted by a pg-boss cron job (`sessions.cleanup`, hourly). This also proves the pg-boss wiring end to end.
- **Session revocation without races:** each user has an `auth_epoch` and each session stores the epoch it was created with. A session is valid only while its epoch equals the user's current one, checked in the same query that loads the session. Disabling a user, resetting a password or changing one increments `auth_epoch` (and deletes sessions as housekeeping). A login that verified the old password before the reset commits a session carrying the old epoch, which is rejected on first use, so login never locks during the deliberately slow password verification. Self-service password change is the exception: it verifies the current password and writes the new one inside one transaction holding the user's row lock (`SELECT … FOR UPDATE`) and rechecks that the requesting session is still on the current epoch, so a concurrent admin reset or second change is serialised and can never be overwritten by a stale request.
- **Sliding cookie:** whenever a request refreshes `last_seen_at` (at most every 5 minutes), the response re-issues the session cookie with a fresh 14-day `Max-Age`, so the browser's expiry slides with the server's.
- **Last admin:** role changes and disable actions run in a transaction that first takes `pg_advisory_xact_lock(<admin-guard key>)`, then counts active admins, then updates. Concurrent demotions are serialised, so exactly one can succeed.
- **Public origin, proxies and CSRF:** the API is reachable only through the web service on the internal network, so it trusts exactly one hop. The web proxy *overwrites* (never appends) `X-Forwarded-For` with the socket address it observed (`server.requestIP`), and sets `X-Forwarded-Proto` and `X-Forwarded-Host` from what it received. The public origin is `QUACKUI_PUBLIC_URL` when set; otherwise `X-Forwarded-Proto://X-Forwarded-Host`; otherwise the request URL's origin. When QuackUI sits behind another TLS-terminating proxy, operators set `QUACKUI_PUBLIC_URL`. For mutating methods, `Origin` must equal the public origin exactly; a missing or `null` Origin is rejected. `Secure` is set on the cookie when the public origin is `https:`. In dev, Vite's proxy drops client-sent forwarding headers and sets the same ones from its connection (shared `apps/web/forwarded.ts`), so behaviour matches production. The client IP for rate limiting is the proxy's `X-Forwarded-For`.
- **Bootstrap admin:** inserted in a migration-adjacent startup step under the same advisory lock, only when `users` is empty. The default password is `quackui-admin`, which meets the 8-character minimum. `must_change_password` is set when the password equals that default, which drives the default-password banner; any successful password change clears it.

### Web app
Vite + React 19 + TypeScript, React Router (data routers), and TanStack Query for server state, using the `packages/shared` zod types for responses. Styling is Tailwind v4 with shadcn/ui (Radix) components. These were chosen now because the report builder needs accessible primitives: menus, dialogs, popovers, and tree views later. The app shell includes login, the default-password banner, top navigation (Sources, Models, Reports, Runs, Admin) with empty-state placeholders, Admin > Users, and Account > Change password.

**Production:** `vite build` produces static files, and `apps/web/server.ts` (Bun.serve) serves them with SPA fallback and proxies `/api/*` to `API_URL` using `fetch`, streaming request and response bodies and preserving `Host`. So the web image is also Bun, not nginx.

**Dev (`compose.dev.yml`):** the Vite dev server with HMR, proxying `/api` to the API, and the API on `bun --watch`, both with source bind-mounts.

### Docker
- **Storage permissions:** the api container starts as root in a small entrypoint that creates `/data/samples` and `/uploads` if missing, `chown`s only those two directories to the run user, then drops privileges with `setpriv` before exec'ing Bun. The run user is `QUACKUI_UID`:`QUACKUI_GID` when set; otherwise it is the owner of `/data`, so a private (`0700`) host folder works without configuration, falling back to 1000:1000 when `/data` is root-owned (Docker creates a missing `./data` bind source as root). Before dropping privileges the entrypoint refuses a symlinked `/data/samples` and checks that the run user can traverse `/data` and write `/data/samples`, failing with a message that says how to fix it. Nothing else under `/data` is touched; DuckDB files there only need to be readable. `scripts/entrypoint-test.sh` exercises these cases against real bind mounts.
- Images are based on `oven/bun:1-debian`, not alpine, because `@duckdb/node-api` ships glibc prebuilt binaries. Builds are multi-stage: install with `bun install --frozen-lockfile` in a deps stage, then copy only what each app needs.
- **Services:**
  - `postgres:17`, with a `pg_isready` healthcheck and the `pgdata` volume.
  - `api`, with a healthcheck on `/api/health`. It depends on Postgres being healthy and mounts `./data:/data` and the `uploads` volume at `/uploads`.
  - `web`, which depends on the api being healthy and publishes `${QUACKUI_PORT:-8080}:8080`.
- The API port is internal only. The dev override publishes it for debugging. Requests sent straight to the API without proxy headers use the request URL's own origin as the public origin (so tests and direct dev access work), unless `QUACKUI_PUBLIC_URL` is set.
- **Config:** env vars with defaults in compose (`${VAR:-default}`). An `.env.example` documents every variable. Postgres credentials default to `quackui`/`quackui`, which is fine because Postgres is not published.

### Sample generation
`packages/seed` exports generator definitions (one per database) and a runner.

**Determinism:**
- Seeded PRNG: pure-TS xoshiro128** seeded via splitmix32 from a hash of (seed, stream), keyed per table, so adding a table doesn't shift the others' streams.
- Generation is ordered: dimensions first, then `sales`, then `returns` (sampled from generated sales lines and carrying `sales_line_id`), then inventory, then `web_analytics` (drawing keys from the retail dimension key lists held in memory). Cross-table consistency comes from this ordering, not from shared streams.
- Generator version 1 pins the date range 2023-01-01 to 2025-12-31. Nothing reads the system clock.
- Rows are written in generation order through the `@duckdb/node-api` appender.
- No use of DuckDB `random()`, which is not deterministic under parallelism.
- Tests compare an md5 over every row of every table in primary-key order, not just counts and sums.

**Process:**
- **Lock:** the API holds a Postgres session-level advisory lock (`LOCKS.samples`) on a dedicated connection for the whole generation. Postgres releases it when the process or container dies, so a killed or recreated container never blocks the next start (hostnames and pids are not reliable across container restarts). Under that lock any leftover `.lock` file is ignored. The standalone CLI, which has no Postgres, uses an exclusive lock file `/data/samples/.lock` (`O_EXCL`, pid, host and start time; stale when that process is gone or older than 30 minutes) and waits up to 2 minutes for another holder. The generator refuses a samples directory that is a symbolic link.
- **Leftovers:** on start, files matching `*.tmp-*` in `/data/samples` are deleted.
- **Writing:** each database is written to `<name>.duckdb.tmp-<runId>` with its schema DDL (including `COMMENT ON` and foreign keys) applied first, then data, then `CHECKPOINT` and close.
- **Publishing:** once every file is complete, the manifest is deleted, each tmp file is `rename`d into place, and a new `.manifest.json` (`{ generatorVersion, scale, seed, files: { name: size } }`) is written via tmp-and-rename last. A crash mid-publish leaves no manifest, which forces a full regeneration on the next start, so readers never get a mixed set they believe is current.
- **Current check:** the manifest exists, version and scale match, and every listed file exists with its recorded size.

The API starts generation in a `Worker` after it is listening, so login and health are never blocked. Status (`idle | generating | ready | failed | disabled`) is held in memory and reported in `/api/health`. Generation is also runnable via `bun run --filter @quackui/seed generate`, for CI fixtures and tests.

**Retail model shape:** the date range is 3 years ending on the current year's 31 December, fixed per generator version rather than to "today", so content stays deterministic. It has 25k customers, 800 products, 20 stores and about 1M sales lines at medium scale (inventory is products × stores × weeks, so product and store counts stay modest), and a roughly 8% return rate varying by category. Inventory snapshots are taken weekly (Sundays) per product and store, to keep row counts reasonable; the spec states this grain. Demand is built as a base, times seasonality, times the weekday effect, times a Zipf product weight, times the promotion lift.

### Testing
- `bun test` runs in every package.
- Unit tests cover the auth helpers, the migration runner ordering, and seed determinism: generate small scale twice and compare per-table checksums.
- API integration tests run against a real Postgres from `docker compose -f docker-compose.yml -f compose.test.yml run --rm api-test`.
- A smoke script (`scripts/smoke.sh`) runs `docker compose up -d --wait`, then checks `/api/health`, logs in as the bootstrap admin, and calls `/api/auth/me`.

## Risks / Trade-offs

- **`@duckdb/node-api` under Bun:** it relies on N-API, which Bun supports, but native addon edge cases exist. → Spike passed on Bun 1.4.5 with `@duckdb/node-api` 2.0.1 (DDL, comments, FKs, appender, READ_ONLY multi-connection; `packages/seed/test/duckdb-spike.test.ts`). The first task is a spike: open a database, create a table, append rows and query it under Bun in the Docker image. Fallback: run DuckDB work in a small Node worker process behind the same package interface.
- **`/data` is a host bind mount:** files are created by the container user, which can give root-owned files on Linux hosts. → Run as the owner of `/data` (or `QUACKUI_UID`/`QUACKUI_GID`, default 1000 for a root-owned folder), and write samples only under `/data/samples`.
- **The Bun HTTP proxy in the web image is custom code** (streaming, headers, websockets later). → Keep it small, test it, and document that nginx or Caddy can replace it, since the API is reachable on the internal network.
- **Default admin credentials** are known to everyone. → Postgres is not published, the banner forces awareness, and `.env.example` and the README tell users to change them for shared deployments.
- **Sample generation time on slow hosts.** → Run it in the background with status reporting, `small` scale for CI, and opt-out via `QUACKUI_SAMPLES=false`. The 60-second `medium` target is measured with 4 cores and 4 GB; if it cannot be met, the implementer stops and raises it rather than shrinking volumes below the spec's bounds.

## Migration Plan

New project, so nothing to migrate. `docker compose down` only stops the stack: it does not reverse migrations. `docker compose down -v` deletes the Postgres and uploads volumes, but the `./data` bind mount (including `./data/samples`) survives and must be removed by hand. Future migrations are forward-only; recovery is by restoring a Postgres backup.

## Open Questions

- Biome versus ESLint plus Prettier for lint and format. Defaulting to Biome; deferrable.
- Whether to add a third sample domain (e.g. SaaS subscriptions) later. Doesn't affect this change's specs.
