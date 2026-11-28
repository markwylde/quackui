# Design

## Context

See proposal.md. Today:
- `packages/report` is pure. It turns blocks into query specs (`blockQueries`), pivots crosstabs (`pivot`, capped at `MAX_CROSSTAB_COLUMNS`) and shapes charts (`chartData`, capped at 100 categories and 12 series).
- `formatValue` lives in `apps/web/src/components/report/results.ts`.
- Chart option building and the ECharts runtime (templates, approved callbacks, assets, palettes) live in `apps/web/src/components/report/charts`.
- Runs keep `QueryResult` JSON per query in `run_queries`, with `truncated` and `result_omitted`.
- `apps/web/server.ts` proxies `/api/*` and lengthens the timeout only for batch queries. The batch route also sets `idleTimeout: 0`, because Bun otherwise drops a quiet request after 10 seconds.
- `QueryService.run` uses the result cache and compares only file size and mtime. `runBatch` never uses the cache; it pins one model version and checks full file and WAL identity around every query.
- `chartData` shapes only the four legacy chart types. Other templates take their fields from `block.bindings` (`blockFields`), and a block may be an `unavailableChart`.
- `docker/api-entrypoint.sh` runs as root, prepares only `/data/samples` and `/uploads`, then drops to a UID and GID taken from the data folder.
- Folder permissions and row-level security are already in place (changes 1 and 2).

## Goals / Non-Goals

**Goals:**
- One server-side export path, used by downloads now and by delivery later: definition, labels, results and principal in; file out.
- PDFs that match the viewer without a second chart or layout implementation.

**Non-Goals:**
- Per-report paper size, orientation or margins; a page-setup editor.
- In this change: Excel charts, pivot tables, or styling beyond number formats and bold headers. A later change may add styling.
- Image export, other formats, and storing exported files.
- Admin switches that turn export off for a role.

## Decisions

### D1. `packages/export`, pure and shared
It takes an `ExportDocument` (title, metadata and, per block: kind, title, grid or flat columns, typed rows, notices, error) and writes CSV or XLSX. Builders create that document from a definition and `QueryResult`s using `packages/report`. Value formatting moves into `packages/report`. Inputs per block type:
- Table: the block's columns, in order, from the main result. Sort-only fields are not exported.
- Crosstab: `pivot` of the main and total results with Max rows applied. An option lifts the 200-column display cap.
- Chart, every template: a flat table of the main result's columns for the fields in `blockFields(block)`, taken from `QueryResult.columns` and `rows`, not from `chartData`. Display limits and renderer omissions don't apply. Inline supplemental chart data is not exported.
- `unavailableChart`: no data, reported with its reason.
- Alternative: write files in the browser. Rejected because delivery has no browser and the server would have to trust client data.

### D2. Writers
CSV is written in-house (RFC 4180, CRLF, UTF-8 with BOM so Excel reads non-ASCII text). The formula guard skips a cell only when its column kind is `number` and the value is a finite JS number or a string matching `^-?\d+(\.\d+)?$` (large integers and precise decimals arrive as strings). Every other string, including headers, non-finite numbers and file metadata, is guarded. XLSX uses a maintained library with streaming writes; task 1.3 confirms it runs on Bun, writes typed cells and never infers formulas from strings.
- Alternative: hand-written OOXML. More code to own for little gain.
- `apps/api/src/query/convert.ts` decides how large integers and decimals arrive. Where a JS number would lose digits, keep exact text.
- Library (task 1.3): **exceljs 4.4.0**, using `stream.xlsx.WorkbookWriter` (rows are committed as they are written; the output stream is collected under the size limit). Checked on Bun 1.4: it writes number, date, boolean and string cells by JS type, a string is always a string cell (`=1+1` stays text; formulas are only written from `{ formula }` objects, which QuackUI never builds), and `useSharedStrings: false` keeps text inline. Tests read the workbook back with exceljs and check the unzipped parts hold no `<f>` element or external link.

### D3. PDF: an internal Chromium renderer
A new `apps/renderer` service (headless Chromium, one internal HTTP endpoint) loads a render-only page built from `apps/web`, hands it the report definition, results, notices and any assets, waits for a ready signal (fonts loaded, charts drawn with animation off) and prints to PDF.
- The page reuses the viewer's components, so chart templates, approved callbacks, the world map, layouts and future content blocks draw the same way.
- Alternatives:
  - A PDF library plus ECharts SVG rendering in the API: smaller, but chart code would have to move out of the web app, and free-form layout and tables would be implemented twice and drift.
  - Chromium inside the API image: puts a large attack surface beside database credentials and data files.
  - Browser print only: can't serve scheduled delivery.
- Isolation: no published port; no database or `/data` access; request interception allows only the bundled page assets and inline data; each job uses a fresh browser context; non-root with Chromium's sandbox on (task 3.1 finds the container settings this needs).
- Assets: the job payload has an `assets` map (id to media type and bytes, shown as `data:` URLs). `ExportService` loads each asset only after checking access, so the renderer never calls the API. Payload size is bounded.
- Sandbox (task 3.1): Chromium's sandbox stays on and the renderer runs as UID/GID 10001 with all capabilities dropped, `no-new-privileges`, a read-only root and an `internal` network. The sandbox needs unprivileged user namespaces, which Docker's default seccomp profile and the `docker-default` AppArmor profile both refuse. `docker/renderer-seccomp.json` is Docker's default profile plus `clone`, `unshare` and `chroot`, and the service runs with `apparmor=unconfined` (`QUACKUI_RENDERER_APPARMOR` names a host profile that allows user namespaces instead). Decision: we accept losing AppArmor's generic confinement for this one container, which holds no credentials or data, to keep Chromium's own namespace and seccomp-BPF sandbox around untrusted page content; running with `--no-sandbox` under AppArmor would be weaker. Verified with `chrome://sandbox` in `scripts/renderer-test.sh`.
- Token: `QUACKUI_RENDERER_TOKEN` if set. Otherwise `api-entrypoint.sh`, while still root, creates a random token file in a volume mounted only into `api` (read-write) and `renderer` (read-only), owned by the API's run UID, with the renderer's fixed GID and mode 0440. The renderer reads it per request and refuses every job while it is missing, so start order doesn't matter.
- Layout: the 1120px page is scaled to A4 landscape width. Blocks are placed in reading order; side-by-side blocks stay side by side while they fit on a page. A table or crosstab taller than its box flows full width after its row of blocks.

### D4. API
- `POST /api/reports/:id/export` with `{format, blockId?, definition?, answers, drill}`. `csv` requires `blockId`; `pdf` is whole-report only. POST because drafts and drill state don't fit in a URL; `handler()` applies its origin check.
- `POST /api/runs/:id/export` with `{format, blockId?}`.
- The response is the file, with `Content-Disposition` (sanitised ASCII name plus `filename*`) and `X-QuackUI-Export-Notices` (encoded, size-bounded JSON) for warnings.
- Live export runs all its specs through one internal batch, factored out of `runBatch`: one model version, one caller access scope and row filter, one source state checked around every query, and no result cache. Looping over cached `run` calls could mix model versions or miss a WAL change. The file states when the batch completed, which may be later than what is on screen. Per-block errors stay per block, including row-security refusals.
- Export routes set `idleTimeout: 0`. The web proxy and the Vite dev proxy give them a long timeout, and Compose passes `QUACKUI_EXPORT_TIMEOUT_S` to both `api` and `web`.
- A client disconnect aborts the export's queries and its renderer job.
- A role-gated refusal (such as a viewer sending a draft) is 403; a report or run the caller can't see is 404.

### D5. Service boundary for delivery
`ExportService.fromRun(runId, {format, blockId}, principal)` returns bytes, file name and notices. The principal is explicit, so a background job can export without a request. It calls `canViewRunData(principal, run)` from row-level security (report view, model use, and admin or an access key equal to the run's). Live export runs as the caller. When the caller's rows are limited, XLSX and PDF say so.

### D6. Limits
`QUACKUI_EXPORT_CONCURRENCY` (2), `QUACKUI_EXPORT_QUEUE` (16), `QUACKUI_EXPORT_TIMEOUT_S` (120), `QUACKUI_EXPORT_MAX_MB` (50), `QUACKUI_EXPORT_PDF_MAX_ROWS` (2000 per block). Existing query row and size limits still apply to live export.

### D7. Print
Print mounts the same print layout in the current tab from results the view already holds, then calls `window.print()`. It does not use the renderer.


### D8. Period dates (from add-relative-date-filters)
Moved here from `add-relative-date-filters` (D7), which shipped before this change. It already provides `in_period`, `QuerySpec.timeZone`, the internal `asOf`, `resultMeta.resolvedPeriods` and the run columns `period_zone`, `as_of` and `resolved_periods`.

A live export takes one `asOf` for all its queries. The request may include the dates the screen shows, only for comparison: if they differ the export carries a notice. Client dates are never used to query. XLSX's information sheet and the PDF header list periods, zone and dates. Run export and run PDF use recorded dates (passed in the renderer payload), and Print uses the dates on screen. Delivered files come from the run. Data-carrying messages state the dates; link-only messages don't, because periods can be prompt answers. A moving period doesn't reset an `on_change` alert's last known outcome.

## Risks / Trade-offs

- [Chromium adds image size and memory] → separate service, bounded jobs, memory limit, restart on crash.
- [Chromium's sandbox may not run under default Docker settings] → settle in task 3.1; do not ship with the sandbox off without recording that decision here.
- [Large XLSX files use API memory] → streaming writer and the size limit.
- [The apostrophe guard changes CSV text on re-import] → only risky text changes; XLSX keeps text exactly.
- [A fresh live batch can differ from the screen] → the file states its data time.
- [A large report hits batch time or size limits] → reported as `export_timeout` or `export_too_large`, saying to add filters or export one block.
- [Later report features] → changes 6–9 each add their own export requirements and tasks, including image assets for the renderer.

## Migration Plan

No database migration. `docker compose up -d --build` adds the renderer and the token volume. Rollback removes the service and routes. API health does not depend on the renderer.
