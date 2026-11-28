# QuackUI

Self-service reporting on DuckDB, without hand-building a semantic layer. Point QuackUI at DuckDB files and it builds a semantic model you drag onto a canvas
to make tables, crosstabs and charts, then share with your team.

> **Status:** foundation release. You get the Docker stack, user accounts and roles, the app shell,
> and realistic sample DuckDB data. Sources, models, the report builder and runs are next.

## Quick start

You need Docker with Compose v2. Nothing else: no Bun, Node or Postgres on the host.

```sh
git clone <this repo> quackui
cd quackui
docker compose up -d
```

Open <http://localhost:8080> and sign in:

- **Email:** `admin@quackui.local`
- **Password:** `quackui-admin`

Change the password straight away (account menu > **Change password**). A banner reminds you
until you do. To pick your own credentials before first boot, set `QUACKUI_ADMIN_EMAIL` and
`QUACKUI_ADMIN_PASSWORD` in `.env`. They only apply when the database has no users.

On first boot QuackUI writes example databases to `./data/samples` (about 15 s). The header shows
"Preparing sample data" until they are ready.

## What's running

| Service    | What it does                                                                                    |
| ---------- | ----------------------------------------------------------------------------------------------- |
| `web`      | Serves the UI on `${QUACKUI_PORT:-8080}` and proxies `/api/*` to the API. The only public port. |
| `api`      | Bun HTTP API: auth, Postgres migrations, background jobs (pg-boss), sample generation.          |
| `postgres` | Stores users, sessions and, later, models, reports and runs. Not published.                     |

Storage:

- `./data` on the host is mounted at `/data`. Put your own `.duckdb` files anywhere in it.
  QuackUI only ever writes to `./data/samples`.
- The `uploads` volume holds uploaded files, and the `pgdata` volume holds the database.

## Configuration

Copy `.env.example` to `.env` and change what you need. Every variable has a working default.

| Variable                                              | Default                                 | Notes                                                                                                                                                             |
| ----------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `QUACKUI_PORT`                                        | `8080`                                  | Host port for the UI.                                                                                                                                             |
| `QUACKUI_PUBLIC_URL`                                  | _(empty)_                               | Set to the URL users browse to (e.g. `https://bi.example.com`) when QuackUI sits behind another proxy or TLS terminator. CSRF checks and `Secure` cookies use it. |
| `QUACKUI_ADMIN_EMAIL` / `QUACKUI_ADMIN_PASSWORD`      | `admin@quackui.local` / `quackui-admin` | Bootstrap admin, created only when there are no users.                                                                                                            |
| `QUACKUI_SAMPLES`                                     | `true`                                  | `false` skips sample generation.                                                                                                                                  |
| `QUACKUI_SAMPLE_SCALE`                                | `medium`                                | `small` (~40k sales lines), `medium` (~1M) or `large` (~10M).                                                                                                     |
| `QUACKUI_LOG_LEVEL`                                   | `info`                                  | `debug`, `info`, `warn` or `error`.                                                                                                                               |
| `QUACKUI_MAX_UPLOAD_MB`                               | `2048`                                  | Largest DuckDB file an admin can upload. Applied by both the web server and the API.                                                                              |
| `QUACKUI_QUERY_TIMEOUT_S`                             | `60`                                    | Longest a query may run (including time waiting for a slot) before it is stopped.                                                                                 |
| `QUACKUI_QUERY_BATCH_TIMEOUT_S`                       | `120`                                   | Whole-report refresh deadline in seconds, including time waiting for a query slot.                                                                                |
| `QUACKUI_QUERY_BATCH_MAX_RESULT_MB`                   | `128`                                   | Combined response limit for one report refresh, in MiB. The per-query limit also applies.                                                                         |
| `QUACKUI_QUERY_MAX_ROWS`                              | `100000`                                | Row cap per query, and the largest top-N limit.                                                                                                                   |
| `QUACKUI_QUERY_MAX_RESULT_MB`                         | `50`                                    | Largest result a query may return.                                                                                                                                |
| `QUACKUI_QUERY_CONCURRENCY`                           | `4`                                     | Queries running at once per API process.                                                                                                                          |
| `QUACKUI_QUERY_QUEUE`                                 | `32`                                    | Queries waiting for a slot; beyond that the API answers 503 with `Retry-After`.                                                                                   |
| `QUACKUI_QUERY_MEMORY_MB`                             | `1024`                                  | DuckDB memory limit per query. Worst case is `CONCURRENCY × MEMORY_MB`, so size the API container for it.                                                         |
| `QUACKUI_QUERY_THREADS`                               | `2`                                     | DuckDB threads per query.                                                                                                                                         |
| `QUACKUI_QUERY_CACHE_TTL_MIN`                         | `60`                                    | How long query results stay cached. `0` turns the cache off.                                                                                                      |
| `QUACKUI_QUERY_CACHE_MAX_KB`                          | `5120`                                  | Results larger than this are not cached.                                                                                                                          |
| `QUACKUI_QUERY_CACHE_TOTAL_MB`                        | `512`                                   | Total cache size kept by the 15-minute purge (oldest entries go first).                                                                                           |
| `QUACKUI_RUN_CONCURRENCY`                             | `2`                                     | Report runs executed at once.                                                                                                                                     |
| `QUACKUI_RUN_RETENTION`                               | `100`                                   | Finished runs kept per report (older ones are purged hourly).                                                                                                     |
| `QUACKUI_RUN_TIMEOUT_S`                               | `3600`                                  | Longest a run may take before it fails with `run_timeout`.                                                                                                        |
| `QUACKUI_RUN_MAX_MB`                                  | `25`                                    | Result data kept per run; rows past this are dropped (counts and SQL are kept).                                                                                   |
| `QUACKUI_UID` / `QUACKUI_GID`                         | owner of `./data` (1000 if root-owned)  | User the API runs as; owns `./data/samples` and uploads.                                                                                                          |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | `quackui`                               | Internal database credentials.                                                                                                                                    |

## Users and roles

| Role   | Can                               |
| ------ | --------------------------------- |
| Admin  | Manage users, sources and models. |
| Editor | Create and edit content.          |
| Viewer | Read and run shared content.      |

Admins manage users under **Admin > Users**. QuackUI always keeps at least one active admin.
Sessions last 14 days of inactivity. Disabling a user or resetting their password signs them out
everywhere. After 10 failed logins for one email, or 50 from one IP, in 15 minutes, further
attempts are refused until the window passes.

## Sources

A source is a DuckDB file QuackUI can read. QuackUI scans the data folder (`./data`, mounted at
`/data`, including `samples/`) recursively at startup, every 10 minutes and when an admin clicks
**Rescan**. Files ending in `.duckdb`, `.ddb` or `.db` that really are DuckDB databases are picked
up; hidden folders, temporary files and links that point outside the folder are ignored. Admins can
also **Upload** a file (stored in the `uploads` volume) and delete uploads that no model uses.

Stay on **File › Sources** after uploading to open an unsaved model draft once the catalog is ready.
If scanning or drafting fails, use **Retry scan** or **Retry draft**. After leaving Sources or
starting another upload, you can return to the registered source and choose **New model from this
source** when it is ready. **Save model** publishes version 1.

Every file is opened read-only, in a separate worker, with extensions and external access
disabled. QuackUI records its tables, columns, keys, comments, row counts and sampled statistics,
and a fingerprint of its structure. A file that disappears is marked **Missing** (not forgotten); a
file that can't be opened is marked **Error** and retried on the next scan. A scan also updates
older catalog statistics for unchanged files while preserving their structural fingerprints.

## Models

A model is the business view reports are built from: facts, dimensions, measures, joins and
hierarchies over one or more sources. Admins can select sources under **File › New › Model**.
QuackUI drafts the model from foreign keys, column names and the data itself. A flat reporting table
can yield measures, field folders and drill-down hierarchies. The editor marks inferred items
_sure_ or _unsure_ and gives a reason for each proposal. Review every unsure item before saving.
Examples it flags: prices (averaged, not summed), stock levels (they don't add up over time), and
links between two facts (they are combined through shared dimensions, never joined directly).

Each save creates a numbered version, and older versions stay readable. If a source changes, open
**Review changes** on the saved model. In Editing, use **Re-infer changes** to propose additions
and flag references to fix. The draft keeps existing edits, retained field IDs and dismissed
suggestions. For a renamed column, select the replacement on the existing field to keep reports
using its ID. If a source changes again before saving, apply fresh inference or use **Review
updated schema**. If another admin saves a version first, use **Apply my edits to the latest
version** and resolve any overlapping edits before saving. See [`packages/catalog/README.md`](packages/catalog/README.md) for the
inference rules.

## Queries

Reports and runs ask a model questions as a _query_: dimensions and measures by id, filters, a
sort and an optional top-N limit (`POST /api/models/:id/query`; `…/query/sql` previews the SQL).
Any signed-in user can run queries. QuackUI compiles each query to DuckDB SQL and runs it in a
private, read-only, in-memory DuckDB with external access off.

- **No double counting.** Each fact table is aggregated on its own, at the requested dimensions,
  and the results are then lined up on those dimensions. Sales and returns by category gives each
  measure its own correct total (no chasm or fan traps). Fact rows whose key matches nothing still
  count, under an empty group.
- **Stock levels.** A semi-additive measure (such as on-hand quantity) asked for without its date
  shows the value on the latest date in each group, after filters. This assumes each snapshot date
  is complete; rows with an unknown date are ignored.
- **Filters.** Dimension filters apply before aggregation, measure filters after. "Is not" and
  "not in" keep empty values; other comparisons drop them. Dates are `YYYY-MM-DD` and compare whole
  days in UTC, also for timestamp columns. Every value is sent as a parameter, never as SQL.
- **Incompatible fields** (a dimension no join connects to a measure) are refused with an
  explanation rather than cross-joined.
- **Grouping by a periodic level alone** (month without year) merges the same month across years.
  Add the coarser levels too.
- **Caching.** Results are cached in Postgres per model version, query and the current size and
  modification time of every source file, so a changed file is never answered from the cache.
- **Freshness of key checks.** Before running, the model is checked against the sources' latest
  scan; a join key that is no longer unique makes the model need review instead of
  double-counting.

See [`packages/query/README.md`](packages/query/README.md) for how a query becomes SQL.

## Reports

A report is a page of blocks built on one model and shared with the whole team. Editors and admins
create them under **Reports > New report**. The editor works like a document designer: the model's
field tree on the left, the page in the middle, and a properties panel on the right.

- **Drag to build.** Drag a field from the tree onto empty page space and a table appears there.
  Drag more fields onto it: onto a column header to insert at that spot, or anywhere on its data to
  add at the end. Every block shows a field bar (columns; axis, legend and values; rows, columns and
  values) where fields can be dropped, reordered and removed, with an **Add** picker for the
  keyboard. Drops that don't fit are refused and say why.
- **Blocks.** A _table_ (columns, sort, top N), a _chart_ (column, bar, line or pie, with an
  optional legend dimension) or a _crosstab_ (rows, columns, values), up to 20 per report. Right-click
  a block (or press Shift+F10) to **Turn into** another type, duplicate it, bring it to the front,
  send it to the back or remove it; right-click a table header to sort, move or remove that column.
  Turn into keeps every field the new type can hold and says what it left out. The properties panel
  sets the title, sort, top N, totals, block filters, and exact position and size.
- **Layouts.** _Free-form_ (the default) places blocks anywhere on a 1120px page, snapping to an 8px
  grid with alignment guides; snapping can be switched off. _Grid_ places blocks on 12 columns.
  Switching converts the arrangement. The viewer shows the page as laid out, scrolls sideways when
  the window is narrower than the page, and stacks blocks in reading order below 768px.
- **Editing keys.** Arrows move the selected block (one grid step, or 1px with snapping off; Shift
  for ten), Alt+arrows resize it, Delete removes it and Escape clears the selection. Ctrl/Cmd+Z
  undoes, Ctrl/Cmd+Shift+Z (or Ctrl+Y) redoes and Ctrl/Cmd+S saves. Undo covers every edit,
  including the name and description, up to 100 steps.
- **Totals.** Crosstab totals are computed by the query engine, not by adding cells, so distinct
  counts, averages and stock levels total correctly.
- **Report filters and prompts.** Report filters apply to every block. A filter can be a
  _prompt_: the viewer answers it, its values are the default, and an optional prompt can be
  cleared. A required prompt with no answer or default holds its blocks until it is answered.
  Answers live in the URL (`?p.<filterId>=<JSON array>`), so a prompted report can be bookmarked.
- **Drill.** In the viewer, a value of a hierarchy level (Year) is a link: clicking it filters to
  that value and replaces the level with the next one (Quarter). A breadcrumb leads back. Drilling
  is never saved.
- **Saving.** The builder saves with a revision number; if someone else saved first you're told
  and can reload. Leaving with unsaved changes asks first. **Home → Refresh Data** rereads the
  connected sources and recalculates the open report in Editing or Reading. The report updates
  together, shows any block errors in place, and records one **Last refresh** time in its footer.
  Refresh uses the unsaved draft in Editing and the applied prompts and drill state in Reading.
- **Models in use.** A model can't be deleted while reports use it; the error says how many.

See [`packages/report/README.md`](packages/report/README.md) for how blocks become queries.

## Runs and schedules

A **run** executes every set-up block of a report against fresh data (the result cache is bypassed) and keeps what it found:

- who or which schedule started it, the report revision, the model version and the prompt answers;
- each query's SQL, parameters, duration, row count, and its result or error;
- a log, from queued to finished.

Any signed-in user can choose **Run now** in the report viewer, which runs with the answers on screen and opens the run. **History** lists the report's runs, and **Runs** in the navigation lists everyone's, filterable by report and status. A run page draws each block as the viewer would, from the stored snapshot, so it still shows what the report looked like after later edits.

Runs go through a pg-boss queue (`QUACKUI_RUN_CONCURRENCY` at a time) and finish as:

- **succeeded**: every block worked;
- **partly failed**: some blocks failed;
- **failed**: no block worked, nothing was set up, the model needed review, the run took longer than `QUACKUI_RUN_TIMEOUT_S`, or a restart interrupted it;
- **cancelled**: whoever started it, or an editor, can cancel a queued or running run.

Editors and admins add **schedules** from the report's Schedules page. A schedule has:

- a name;
- a frequency (hourly, daily, weekdays, weekly, or a five-field cron);
- a time zone;
- answers for the report's prompts.

The dialog previews the next run times. Turns must be at least 5 minutes apart. If a schedule's previous run is still going, that turn is recorded as **skipped**. Turns missed while QuackUI was down aren't run. Viewers can see schedules but not change them.

Each run keeps at most `QUACKUI_RUN_MAX_MB` of result rows; past that, rows are dropped but counts and SQL are kept. The newest `QUACKUI_RUN_RETENTION` finished runs per report are kept, and older ones are purged hourly. Deleting a report deletes its runs and schedules.

## Browser commands

Browser tools that can evaluate JavaScript in a QuackUI tab can call `window.quack.help()` to
discover commands and `window.quack.invoke(id, input)` to run them. Commands use the signed-in
session and share the workspace and editor drafts with the user. See the
[browser command guide](apps/web/browser-commands.md) for examples.

## Sample data

- **`retail.duckdb`:** a star schema with `sales`, `returns` and `inventory_snapshots` facts;
  date, customer, product, store and promotion dimensions; foreign keys; and comments on every
  column.
- **`web_analytics.duckdb`:** `sessions` and `page_events` over the same customers and products,
  deliberately without foreign keys.

Both are deterministic: every install gets the same rows. See
[`packages/seed/README.md`](packages/seed/README.md) for the schema and the modelling edge
cases they contain.

## Development

Everything runs in Docker. `scripts/bun.sh` runs Bun in a container with the repo mounted.

```sh
scripts/bun.sh install                                     # install workspace deps
docker compose -f docker-compose.yml -f compose.dev.yml up # hot reload: Vite on :8080, API on :3000
scripts/bun.sh run typecheck                               # tsc across the workspace
scripts/bun.sh run lint                                    # Biome
scripts/test.sh                                            # all tests (unit + integration vs Postgres)
scripts/test.sh bun test --cwd apps/api                    # one package
scripts/smoke.sh                                           # end-to-end check of the Docker stack
scripts/e2e.sh                                             # Playwright browser tests on an isolated stack (screenshots in e2e/screenshots)
scripts/entrypoint-test.sh                                 # API entrypoint storage/permission checks
```

Layout:

```
apps/api         Bun.serve API (routes, auth, migrations, jobs, sample bootstrap)
apps/web         Vite + React SPA and server.ts (static files + /api proxy)
packages/shared  zod contracts shared by API and web
packages/seed    deterministic sample generators
packages/config  shared tsconfig
docker/          Dockerfiles and entrypoint
e2e/             Playwright browser tests (run in Docker by scripts/e2e.sh)
openspec/        specs and change proposals
```

See [`AGENTS.md`](AGENTS.md) for conventions.

## Stopping, upgrading and resetting

```sh
docker compose down          # stop; all data is kept
docker compose up -d --build # upgrade after pulling; migrations run automatically
docker compose down -v       # also deletes the Postgres and uploads volumes
```

`down -v` does **not** delete `./data` (a host folder), and it does not undo migrations.
Delete `./data/samples` yourself if you want samples regenerated. Migrations are forward-only;
back up the `pgdata` volume before upgrading anything you care about.
