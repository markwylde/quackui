# Tasks

## 1. Contracts and catalog package

- [x] 1.1 Add zod contracts in `packages/shared`:
  - `sources.ts`: Source, SourceStatus, Catalog, ColumnStats (JSON-safe wire format for BIGINT, DECIMAL and temporal values), list response with `scanning`.
  - `models.ts`: TableRef, Inference, ModelDefinition (table ids and descriptions, `column: null` only with `count`, hierarchy `qualified`), Model, ModelVersion with source bindings, ModelStatus, Problem, and draft/create/update requests with `expectedVersion`.
  - Verify with `packages/shared` tests that parse a sample definition and reject unknown aggregations and a `null` column with `sum`.
- [x] 1.2 Create `packages/catalog`: a workspace package with an `@duckdb/node-api` dependency, a tsconfig, a test script, and exports `.` and the browser-safe `./validate`. Add it to both Dockerfiles. Implement `discover.ts`:
  - walk without following directory symlinks;
  - accept file symlinks only after a realpath containment check;
  - skip hidden, tmp and wal files;
  - check the extension and the `DUCK` header.
  - Verify with tests covering nested files, a SQLite file named `.db`, a text file named `.duckdb`, hidden directories and an escaping symlink. Also verify that `docker compose build` succeeds.
- [x] 1.3 Implement `introspect.ts`:
  - **Setup:** an operation-time containment check, an in-memory instance with autoload off, `ATTACH … (READ_ONLY)`, then external access off and the configuration locked.
  - **Contents:** tables, columns, comments, primary/unique/foreign keys, and row counts.
  - **Statistics:** reproducible `reservoir … REPEATABLE (42)` sampled stats; unsupported types recorded without stats; null-safe stats for all-null columns.
  - **Exact checks:** uniqueness for join-target candidates, and ancestor-qualified FD checks for hierarchy candidates (sampled above 5M rows and flagged as such).
  - Verify against the small samples: expected tables, retail foreign keys, comments, stats, `dim_store` chain FDs passing, and `dim_product.product_id` verified unique.
  - Verify that file bytes and mtime are unchanged, that a corrupt file throws a clear error, that a table with LIST/STRUCT columns introspects, and that two runs give identical stats.
- [x] 1.4 Implement `fingerprint.ts`: canonical structural JSON hashed with sha256, excluding comments and stats. Verify that a data-only insert keeps the fingerprint, a dropped column changes it, and a comment edit keeps it.
- [x] 1.5 Implement `infer.ts` per the design: relationships with deterministic target choice, table roles, joins only to dimensions with fact-to-fact links turned into degenerate dimensions, columns and measures, additivity, semi-additivity over a date dimension id, calendar and other hierarchies, labels, and deterministic ids. Verify a test for every retail spec scenario:
  - facts and dimensions are `sure`;
  - declared joins to dimensions are `sure`;
  - `returns.sales_line_id` is a dimension, not a join;
  - year and postal_code columns are dimensions;
  - unit_price and list_price are `avg`/`non_additive` and `unsure`;
  - on_hand_qty is `semi_additive` over `dim_date.full_date`;
  - the snapshot count is `sure`;
  - the three hierarchies are present, with the calendar one `qualified`.

  Also verify web_analytics plus retail (sessions to customer/date, page_events to product, `page_events.session_id` as a dimension, all `unsure`), an ambiguous cross-source target, and draft determinism.
- [x] 1.6 Implement the browser-safe `validate.ts`. It checks:
  - references, duplicate ids and table refs, and items on ignored tables;
  - kind/type compatibility, sum or avg on non-numeric columns, and `null` columns without `count`;
  - the `semi_additive.over` reference;
  - join column lists, type compatibility, dimension targets and unique targets;
  - cycles and ambiguous paths;
  - hierarchy levels and ordering;
  - no measures, and unreviewed unsure items.

  Verify a test per problem kind, a composite-key join, that a reviewed retail draft validates clean, and that the subpath has no DuckDB import (bundle check in the web build).

## 2. API: sources

- [x] 2.1 Add migration `0002_sources_models.sql`: sources, source_catalogs, models, model_versions, and model_version_sources (with `ON DELETE RESTRICT` to sources and `ON DELETE CASCADE` from models/versions). Verify migration tests apply it once and that a rerun applies nothing.
- [x] 2.2 Add the introspection Worker and the `sources` service:
  - the scan state machine from the design, covering data files and registered uploads;
  - error sources retried on every scan;
  - pg-boss `sources.scan` (at startup, after samples finish, on a 10-minute cron, after uploads and on demand), which also introspects pending sources;
  - the global scan advisory lock and per-source advisory locks;
  - Worker termination on a 5-minute timeout.

  Verify integration tests for: samples registered after a scan; startup scan with samples disabled; missing then reappearing (`pending` then `ready`); a modified file re-introspected; an error retried and recovering without a file change; a removed upload going `missing`; a corrupt file going to `error` without affecting others; and a symlink swapped before introspection being refused.
- [x] 2.3 Add routes:
  - `GET /api/sources` (with `scanning`) and `GET /api/sources/:id`;
  - `POST /api/sources/scan` (admin, 202);
  - `DELETE /api/sources/:id` (admin, uploads only, 409 naming the model when any version references it, under the per-source lock).

  Verify role tests (viewers can read; editors and viewers get 403 on mutations), that deleting a data-folder source is refused, and that non-uuid ids and path-like ids are rejected.
- [x] 2.4 Add `POST /api/sources/upload` (admin):
  - raw streamed body to `/uploads/.incoming`;
  - name sanitised;
  - byte limit from `QUACKUI_MAX_UPLOAD_MB`, otherwise 413;
  - header check plus read-only validation, otherwise 400;
  - insert and rename in one transaction, with the temp file cleaned up on failure;
  - startup sweep of `.incoming` files older than one hour.

  Set `maxRequestBodySize` on both the API and `apps/web/server.ts`, and pass the variable through Compose. Verify:
  - success;
  - a non-DuckDB file is rejected and leaves no file;
  - an oversize upload is rejected;
  - editors get 403;
  - a 200 MB upload through the web server succeeds (test in `apps/web/test`, plus the e2e/smoke stack).

## 3. API: models

- [x] 3.1 Add `POST /api/models/draft` (admin): alias normalisation with collision suffixes, user aliases validated, inference run on current catalogs. Verify that retail and retail+web_analytics drafts are returned, that `Sales 2024.duckdb` and `sales-2024.duckdb` become `sales_2024` and `sales_2024_2`, and that a source in `error` or `missing` is rejected with 400.
- [x] 3.2 Add:
  - `POST /api/models` and `PUT /api/models/:id`: transactional save with a row lock, `expectedVersion` (409 when stale), ready-source check, validation against the same snapshot (400 with problems), version source bindings with fingerprints, and alias immutability for kept sources;
  - `DELETE /api/models/:id`;
  - `GET /api/models`, `GET /api/models/:id` (computed status and breakage), `GET /api/models/:id/versions` and `GET /api/models/:id/versions/:n`.

  Verify tests for:
  - create v1, then edit to v2 with v1 unchanged, including its sources;
  - concurrent edits, where exactly one succeeds;
  - an unreviewed item gives 400, a duplicate name gives 409, and an alias rename gives 400;
  - a missing source on save gives 400;
  - role checks;
  - `needs_review` after a dropped column, with the broken measure listed; a data-only change staying `ok`; and a new version restoring `ok`;
  - deleting an upload referenced by an old version gives 409;
  - the history list.

## 4. Web

- [x] 4.1 Extend the API client so `ApiError` keeps `details`, and add an XHR upload helper with progress. Build:
  - the Sources page: list with location, path, size, tables, status/error and last scan; admin Rescan and Upload with progress; Delete for uploads; refetch while scanning or pending;
  - the source detail view: tables with row counts and comments; a column grid with types, nullability, comments, PK/UQ/FK markers and approximate distinct counts; relationships.

  Verify component tests for viewer vs admin actions, error display, the FK target shown, and polling stopping when idle.
- [x] 4.2 Build the Models page (list with sources, version, status and updated time) and the model detail view: field tree grouped by table/folder with nested hierarchies, measures with aggregation, joins, version history, and a needs-review explanation. Make the field tree a reusable `FieldTree` component. Verify component tests for the tree and the needs-review banner.
- [x] 4.3 Build the create/edit wizard:
  - pick sources and aliases (normalised defaults);
  - "Needs your review" list first, with reasons;
  - tabs for tables, dimensions, measures, joins and hierarchies, with inline edits and add/remove;
  - live shared validation;
  - Save disabled, with a pointer to the first unreviewed item;
  - server problems and 409s shown inline per item.

  Verify component tests for review gating and for changing `unit_price` into a dimension.
- [x] 4.4 Extend `e2e/tests` (Playwright in Docker): sources listed after boot; browse the `sales` columns; upload a DuckDB file; create a retail model through the wizard, reviewing every unsure item; see it at v1 with hierarchies; edit it to v2; the viewer sees it read-only. Verify that `scripts/e2e.sh` passes.

## 5. Docs and integration

- [x] 5.1 Update:
  - README: Sources and Models sections, `QUACKUI_MAX_UPLOAD_MB`;
  - AGENTS.md layout: `packages/catalog`;
  - `.env.example`;
  - `packages/catalog/README.md`: inference rules and how to add one.

  Verify that links and commands are correct.
- [x] 5.2 On a clean stack, run `scripts/test.sh`, `scripts/e2e.sh`, `scripts/smoke.sh`, lint and typecheck. Verify that all pass and that the retail sample yields a valid model end to end.
