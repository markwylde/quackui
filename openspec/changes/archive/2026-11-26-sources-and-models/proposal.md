# Proposal

## Why

QuackUI can sign people in and ships sample DuckDB files, but nothing can read them yet. Reports need a semantic layer (facts, dimensions, measures, joins) to drag from. QuackUI's promise is that nobody hand-builds the model: the computer drafts the model from the database's own metadata, and a person only reviews what it is unsure about. This change delivers that layer, and the query engine and report builder are built on it.

## What Changes

- **Sources:**
  - QuackUI discovers DuckDB files by recursively scanning `/data`, including the generated samples. It scans on startup, every 10 minutes and on demand.
  - Admins can upload DuckDB files into `/uploads`.
  - Each source is introspected read-only for schemas, tables, columns, types, primary keys, foreign keys, comments and row counts, plus sampled per-column statistics.
  - Each source gets a schema fingerprint. A source whose file disappears is marked missing, not deleted.
- **Sources UI:** the Sources page lists every source with its status, and a detail view browses its catalog.
  - Admins can rescan, upload and delete uploaded sources.
- **Models:**
  - A model is a named semantic layer over one or more sources, each attached under a stable alias.
  - Its definition holds tables (fact, dimension or ignored), dimensions, measures (with aggregation and additivity), joins and hierarchies.
- **Inference:** a deterministic engine drafts a model from the catalogs and statistics. Every item is marked `sure` or `unsure`, with a human-readable reason. Facts that reference other facts at a different grain are kept separate rather than joined, so they can't double-count.
- **Create-model wizard** (admins): pick sources, review the unsure items first, adjust anything, then save. Every unsure item must be reviewed before the model can be saved.
- **Versioning:**
  - Each save creates an immutable, numbered version that records its sources (alias, identity and schema fingerprint). Saves are transactional, and stale edits are rejected.
  - A model whose source schema changed, or whose source went missing, is flagged "needs review" and shows what changed. Saving a new version clears the flag.
- **Models UI:** the Models page lists models with status and version. A detail view shows the field tree (dimensions, measures, hierarchies) that reports will use, plus the version history.
- New Postgres tables via migration `0002`, a new `packages/catalog` library, and API routes under `/api/sources` and `/api/models`.

## Capabilities

### New Capabilities
- `data-sources`: discovery, upload, read-only introspection, fingerprints and status of DuckDB files, and the Sources screens.
- `semantic-models`: model definitions over one or more sources, inference with confidence, the review wizard, validation, versioning and needs-review detection, and the Models screens.

### Modified Capabilities
None. `app-shell` already says that unbuilt sections show an empty state; Sources and Models simply stop being unbuilt.

## Impact

- **New package `packages/catalog`:** discovery, DuckDB introspection, fingerprinting and inference (pure functions over a catalog). It uses `@duckdb/node-api`, the driver the seed package already uses.
- **`apps/api`:**
  - New routes, migration `0002_sources_models.sql` and a pg-boss scan job.
  - Introspection runs in a Worker so the API keeps serving.
  - New setting `QUACKUI_MAX_UPLOAD_MB` (default 2048), applied as the maximum request body size on both the API and the public web server.
- **`packages/shared`:** zod contracts for sources, catalogs, model definitions and versions.
- **`apps/web`:** Sources list and detail, Models list and detail, and the create/edit model wizard, replacing two coming-soon pages.
- **Security:** sources are addressed by id, never by client-supplied path. Resolved paths must stay inside `/data` or `/uploads`. DuckDB files are opened read-only, with extension autoloading and external access disabled.
