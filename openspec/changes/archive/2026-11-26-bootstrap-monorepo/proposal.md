# Proposal

## Why

QuackUI is a self-hosted report builder on top of DuckDB. Before any modelling or reporting work can land, the project needs its foundation: a Bun monorepo, a one-command Docker stack, user accounts so reports can later be shared with a team, and realistic sample DuckDB data so the product is useful the moment it starts.

## What Changes

- Create a Bun-workspaces TypeScript monorepo with `apps/` (deployables) and `packages/` (shared libraries).
- Add `apps/api`: a `Bun.serve` HTTP API with a health endpoint, Postgres connection, SQL migrations run on startup, and a pg-boss instance ready for later job work.
- Add `apps/web`: a Vite + React + TypeScript single-page app with login, first-run awareness, and an authenticated app shell (navigation placeholders for Sources, Models, Reports, Runs, Admin).
- Add `AGENTS.md` describing repository conventions for humans and coding agents.
- Add `packages/shared` (API contracts/types), `packages/seed` (deterministic DuckDB sample data generator) and `packages/config` (shared tsconfig/lint settings).
- Add Docker-native runtime: `docker-compose.yml` with `postgres`, `api` and `web` services, `/data` and `/uploads` volumes, healthchecks and env defaults, so `git clone` + `docker compose up -d` yields a working app.
- Add local user accounts with roles (`admin`, `editor`, `viewer`), cookie sessions, a bootstrap admin created from environment variables on first boot, and admin user management (create, change role, disable, reset password).
- Generate procedural, seeded sample DuckDB files into `/data/samples` on first boot (idempotent, versioned), starting with a retail star schema containing multiple fact tables, conformed dimensions, declared foreign keys and column comments.

Out of scope (later changes): source discovery/upload, models and inference, query engine, report builder, runs and schedules.

## Capabilities

### New Capabilities
- `deployment`: How QuackUI is packaged and started — compose services, volumes, configuration via environment, startup ordering, migrations and health reporting.
- `user-auth`: Local accounts, roles, sessions, bootstrap admin and admin user management.
- `sample-data`: Deterministic generation of example DuckDB databases available to every fresh install.
- `app-shell`: The authenticated web frame — sign-in gate, navigation, account menu, user administration screen and sample-data status.

### Modified Capabilities
<!-- None: no existing specs. -->

## Impact

- New repository layout (`apps/api`, `apps/web`, `packages/*`), root `package.json` workspaces, `bun.lock`.
- New dependencies: `@duckdb/node-api`, `pg-boss`, Postgres client (Bun's built-in `Bun.sql`), React, Vite, React Router, TanStack Query, zod.
- New infrastructure: Postgres 17 container, Docker images for api and web.
- Host requirement is only Docker with Compose v2; Bun is not required on the host (it is not installed on the current dev machine).
