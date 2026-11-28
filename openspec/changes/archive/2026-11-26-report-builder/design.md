## Context

The archived changes give us:
- **sources-and-models:** models with dimensions, measures, joins and hierarchies, plus a `FieldTree` component on the model detail page.
- **query-engine:** `POST /api/models/:id/query` takes `{spec: {dimensions, measures, filters, sort, limit}, cache: "use" | "refresh"}` and returns typed columns, rows, `truncated`, `cached` and `ranAt`. Its errors:
  - 400 `invalid_query` with problems (incompatible fields are problems with code `incompatible`);
  - 409 `model_needs_review` and `source_not_ready`;
  - 504 `query_timeout`, 503 `busy`, 422 `query_too_large`, 500 `query_failed`.
  - The engine allows at most 50 fields and 50 filters per query, and sorts only on queried fields.

The web app is React 19 with react-router 7 in `BrowserRouter` (moved to a data router by D7), TanStack Query, Tailwind 4, Radix primitives and lucide icons. It has no chart library. Roles: `viewer` < `editor` < `admin`, enforced by `handler({access})`.

Runs and schedules (change 5) will execute reports on the server, so the translation from a report to queries must not live only in React.

## Goals / Non-Goals

**Goals:**
- Saved, shareable reports with table, chart and crosstab blocks, report and block filters, prompts and hierarchy drill.
- A drag-and-drop builder that also works from the keyboard.
- One pure implementation of "report → query specs", crosstab pivoting and chart shaping, shared by the browser now and the server later.
- Correct totals: totals come from the engine, never from summing cells.

**Non-Goals:**
- Server-side runs, history, snapshots and schedules (change 5).
- Exports.
- Private reports or sharing lists.
- Free-form pixel layout.
- Calculated fields.
- Conditional formatting.
- Drill-through.
- Changing a report's model.

## Decisions

### D1. Report definition contract (`packages/shared/src/reports.ts`)

```ts
ReportFilter = Filter & { id: string; prompt?: { label: string; required: boolean } }
// For a prompt, `values` holds the default; empty = no default. Prompt ops must take values
// (not is_null/not_null).
BlockBase  = { id: string; title?: string; width: "full" | "half" | "third"; filters: Filter[] }
TableBlock    = BlockBase & { type: "table";    columns: FieldId[]; sort: Sort[]; limit?: number }
ChartBlock    = BlockBase & { type: "chart";    chart: "column" | "bar" | "line" | "pie";
                              category: FieldId | null; series: FieldId | null;
                              measures: FieldId[]; sort: Sort[]; limit?: number }
CrosstabBlock = BlockBase & { type: "crosstab"; rows: FieldId[]; columns: FieldId[];
                              measures: FieldId[]; sort: Sort[];
                              totals: { rows: boolean; columns: boolean; grand: boolean } }
ReportDefinition = { filters: ReportFilter[]; blocks: Block[] }   // 1..20 blocks, 0..20 report filters
```

- The zod schemas are structural only: ids, sizes (≤ 50 fields per block, ≤ 20 report filters, ≤ 20 filters per block), enums, and `limit` from 1 to 10,000. A body that fails them gets the handler's usual 400 `bad_request`.
- Model-aware rules live in `validateReport` (D2), because they need the model.
- Field ids are the model item ids the query engine already uses (`d:` dimensions, `m:` measures).
- Hierarchies are not stored as fields. Dropping a hierarchy stores its top level's dimension id, and drill finds the hierarchy from the dimension (D5).
- Block filters may name a dimension, or a measure that is in the block. Report filters and prompts name dimensions only, because a measure filter has no meaning across blocks that don't show the measure.
- Chart and crosstab rules:
  - Pie charts have exactly one measure and no series.
  - A series allows only one measure and no `limit`. Top N with a series would cut rows rather than categories.
  - Crosstab `limit` is omitted: the server row cap applies, and the pivot caps columns (D6).
  - Crosstabs take no measure filters. The engine filters measures after aggregation, so coarser totals would include groups the cells hide.
- Chart measures must be numeric. The model has no column types, so this is checked when drawing: a measure whose result column kind isn't `number` is left out with a note ("X isn't numeric and can't be charted") rather than refused at save time.
- **Readiness:**
  - A table is ready with at least one column.
  - A chart is ready with a category and at least one measure.
  - A crosstab is ready with at least one row and one measure.
  - Blocks that are not ready are saveable, never query, and show what they need (builder) or "Not set up yet" (viewer).

*Alternative:* store a QuerySpec per block. That would duplicate the role information (rows vs columns) that the pivot and chart need, and would make drill awkward.

### D2. `packages/report` (pure, browser- and server-safe)

- **`validateReport(def, model) → Problem[]`**
  - Problem codes:
    - fields and ids: `unknown_field`, `wrong_role`, `duplicate_field`, `duplicate_id` (block or filter ids);
    - sorts: `sort_field` (not shown in the block), `duplicate_sort`;
    - chart rules: `pie_measures`, `pie_series`, `series_measures`, `series_limit`;
    - filters: `filter_field` (a report filter on a measure, or a block measure filter not in the block or on a crosstab), `filter_op` (an operator that doesn't fit the kind: `contains`/`starts_with` for text only, order comparisons not for booleans), `filter_values` (arity from `OP_ARITY`, and type: numbers for number, `YYYY-MM-DD` strings for date, booleans for boolean, strings for text);
    - prompts: `prompt_op` (an operator without values).
    - A prompt's default may be empty; when present it is checked like any filter.
  - `ReportProblem = Problem & { blockId?: string; filterId?: string }`.
  - The same filter checks validate prompt answers (D8).
  - Empty blocks are valid. They show "Drag fields here" in the builder and are skipped in the viewer, so a new report (one empty table) can be created and saved.
- **`blockQueries(block, report, ctx, model)`** returns `{ specs: { main: QuerySpec; rowTotals?; colTotals?; grand? } }`, `{ waiting: promptIds }` or `{ incomplete: needs }`.
  - `ctx = { answers: Record<filterId, FilterValue[] | undefined>, drill: DrillState }`.
  - Filters are combined in this order: report filters, then answered prompts, then block filters, then drill filters.
  - Each prompt yields exactly one filter: its answer (`{values}`), else its default if non-empty, else nothing. `{cleared: true}` (optional prompts only) yields nothing even with a default. A required prompt with neither answer nor default yields `waiting`.
  - If the merged filters exceed 50, it returns a problem instead of specs. Validation keeps the saved filters to at most 40.
  - Table: `dimensions` are the dimension columns, `measures` the measure columns, plus `sort` and `limit`. Column order is restored from `block.columns`.
  - Chart: the category and series become dimensions. Without a user sort, it defaults to the category ascending (line, column, bar) or the measure descending (pie).
  - Crosstab: `main` uses the rows and columns as dimensions.
    - `rowTotals` uses the rows alone and is built only when `totals.rows` is set and there are columns.
    - `colTotals` uses the columns alone and is built when `totals.columns` is set.
    - `grand` uses no dimensions and is built when `totals.grand` is set.
    - Total specs have no sort and no limit (values are looked up by key), the same filters, and all of the block's measures.
- **`pivot(main, rows, cols, measures, totals?)` → grid model.**
  - It returns row keys, column keys (capped at 200, with `columnsTruncated`), a cell lookup and total lookups.
  - Keys are encoded with `JSON.stringify` of the value tuple, so `null` and the string `"null"` stay distinct.
  - Rows and columns keep the server's sort order of first appearance. Columns are sorted by their values ascending, with nulls last.
  - `incomplete` is set when any of the main or total results is `truncated`; the block shows a warning above the grid.
  - A missing cell (no row) renders empty. A null measure renders "–", so the two stay distinguishable.
- **`chartData(result, block)` → `{ categories, series: { key, label, values }[], truncated, incomplete, dropped }`.**
  - It caps at 100 categories and 12 series. Series beyond the cap are dropped (not merged into "Other", because merging is wrong for non-additive measures), and `truncated` is set. `incomplete` mirrors the server's `truncated`.
  - Values: numbers are plotted. Numeric strings (big integers, wide decimals) are converted with `Number` for plotting, but tooltips show the original text. Null, non-finite or non-numeric values are gaps: no bar, and a break in the line.
  - Pie: negative values are left out and counted in `dropped`. Percentages are of the slices shown, and the note says so when categories were cut.
- **`drillable(dimId, model)` and `applyDrill`** (D5).

The API uses `validateReport` when saving. The browser uses all of these. Change 5 will call `blockQueries` on the server.

### D3. Storage and API

Migration `0005_reports.sql`:

```sql
CREATE TABLE reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name citext NOT NULL UNIQUE,
  description text,
  model_id uuid NOT NULL REFERENCES models(id) ON DELETE RESTRICT,
  definition jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reports_model_idx ON reports (model_id);
```

Routes (`apps/api/src/reports/routes.ts`, all through `handler()`):

| Route | Access | Notes |
|---|---|---|
| `GET /api/reports` | viewer | Summaries: id, name, description, model {id, name}, block count, revision, createdBy/updatedBy display names and times. Sorted by `updated_at desc`. |
| `POST /api/reports` | editor | `{name, description?, modelId, definition?}` → 201. The default definition is one empty table block. 404 for an unknown model; 409 `name_taken`. |
| `GET /api/reports/:id` | viewer | Summary plus `definition` and the model's `currentVersion`. |
| `PUT /api/reports/:id` | editor | `{name, description, definition, revision}`. Validated against the model's current version (400 `invalid_report` with problems). The update runs `WHERE id = $1 AND revision = $2`; zero rows on an existing report gives 409 `stale_revision`. |
| `DELETE /api/reports/:id` | editor | 204. |
| `POST /api/reports/:id/duplicate` | editor | Names it "X (copy)", then "X (copy 2)" and so on; 201. |

- Unique violations map to 409 `name_taken` (as for models). Duplicate retries the next copy number up to 5 times on a unique violation.
- **Locking:**
  - Report create and update run in a transaction that first takes `SELECT … FROM models WHERE id = $1 FOR SHARE`, then loads the current version, validates and writes.
  - Model update already locks the model row `FOR UPDATE`, so a report is always validated against the version that is current when it commits.
  - Model delete runs in a transaction that locks the model `FOR UPDATE`, counts reports, and returns 409 `model_in_use` with `details: { reports: n }`, or deletes.
  - A foreign-key violation (`23503`) from either side is mapped to 409 `model_in_use` (delete) or 404 `not_found` (create), as a backstop.
- Saving checks structure and `validateReport`, not runnability. A model that needs review can still be saved against, and blocks show the engine's 409 when run. This lets editors fix reports while a model is being reviewed.

*Alternative considered:* immutable report versions like models. Reports change far more often. Change 5 snapshots the definition into each run, which covers auditing, so a revision counter for optimistic concurrency is enough here.

### D4. Running blocks in the browser

- Each block renders a `useQuery` per spec, keyed by `["query", modelId, spec, refreshToken]` and calling `api.runQuery`.
- TanStack Query de-duplicates identical specs across blocks. The server cache makes repeats cheap.
- In the builder, the definition is debounced by 400 ms before specs are derived, so typing a title or dragging doesn't fire a query per keystroke. AbortSignals from TanStack Query cancel superseded requests, and the API frees their slots.
- **Refresh** puts every current query key into a `bypass` set and calls `invalidateQueries` for them. The query function removes its key from the set when it starts and sends `cache: "refresh"` if the key was there. So exactly the fetches that refresh started bypass the cache, and later fetches (prompt changes, retries, drill) use it. A refresh during an in-flight request cancels it and starts a bypassing one.
- Errors map to in-block messages:
  - `invalid_query` lists its problems with field labels;
  - `model_needs_review` and `source_not_ready` link to the model;
  - `query_timeout` and `busy` offer a retry;
  - `query_too_large` suggests adding filters or a top N;
  - anything else (`query_failed`, network) shows a generic message with a retry.
- Each block footer shows "computed <relative time>", taken from `ranAt`, with "(cached)" when the result came from the cache.

### D5. Drill

- **`drillable(block, fieldId, model)`**:
  - It finds the first hierarchy (in model order) whose `levels` contain the field at index i < last.
  - It returns `{hierarchyId, index}` only if `levels[i + 1]` is not already one of the block's fields. This avoids duplicate fields.
- **Drill state** per block (one active drill path per block):

  ```ts
  { hierarchyId: string, field: string /* original field */, startIndex: number,
    filters: { field: string, value: FilterValue }[] }
  ```

  - The hierarchy is stored, not recomputed per level, so overlapping hierarchies can't switch.
  - Depth = number of clicks; the current level is `levels[startIndex + depth]`.
- **On click**, the filters gain:
  - `eq` on the clicked level's value;
  - `eq` on every other level of the same hierarchy that has a value in the clicked row (table row or crosstab row; for charts, the category and series), for example Year from a Year + Quarter table.
  - Earlier clicks' filters stay. Duplicate fields keep the latest value.
- **`applyDrill`** replaces the field with the current level in every role (columns, category, series, rows, crosstab columns, sorts) and appends the `eq` filters.
- **Limits:**
  - Drilling stops at the finest level, and wherever the next level is already in the block.
  - A null value isn't drillable (`eq null` matches nothing); the cell is not a link.
- **Breadcrumb:** "All › 2024 › Q2" pops to any depth. "All" clears the state.
- **Scope:** drill applies in the viewer only; the builder canvas shows the saved shape. Drill is component state. It is not saved, not put in the URL, and kept when prompts change (its filters still compose). It is cleared when the report reloads.

### D6. Rendering

- **Table:** a semantic `<table>`.
  - Measures are right-aligned and formatted with `Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })`. Numeric dimensions (years, codes) are shown as they are, without digit grouping.
  - Numbers above 2^53 arrive as strings and are shown verbatim. Dates are shown as given, and nulls as blank.
  - The block shows "Showing the first N rows" when `truncated`.
- **Crosstab:** a `<table>` with grouped column headers (`colSpan`) and row headers. A repeated outer row value is shown once and left blank below (not `rowSpan`), which keeps every row a complete set of cells for sorting and screen readers.
  - With several measures, each column key has one sub-column per measure.
  - Totals render in a bold row and column.
  - Beyond 200 column keys, the block shows the first 200 and a note.
- **Charts:** in-house SVG in `components/report/charts/` (the four chart types are simple), with no dependency.
  - A shared layout computes "nice" ticks for the value axis (1/2/5 × 10^k) and truncates long category labels with a full `<title>`.
  - Each mark has a `<title>` tooltip.
  - Colours come from a fixed 12-colour palette of CSS variables that read in light and dark themes.
  - Every chart has a visually hidden `<table>` with the same data, as its text equivalent.
  - Column and bar charts group multiple measures and series side by side. Line charts draw one path per series, with points. Pie charts draw slices with the percent in the legend.
  - Pie charts render nothing for zero or negative totals and say so.
  - Value axes include zero.

### D7. Builder interactions

- **Field tree:** `FieldTree` gains an optional `draggable` mode.
  - Each item sets `dataTransfer` type `application/x-quackui-field` with `{kind, id}`.
  - Hierarchies carry `{kind: "hierarchy", id}`, and the drop handler maps them to the top level.
- **Drop zones:**
  - Each zone declares what it accepts (`dimension`, `measure` or `any`) and a cap (category 1, series 1, pie measures 1).
  - On dragover a zone highlights as accepted or refused. A refused drop shows an inline message ("Rows take dimensions") for 4 s.
  - Each zone has an "Add field" button that opens a searchable dropdown of acceptable fields. This is the keyboard path and the one tests and e2e use.
  - Chips in a zone can be removed (×) and moved left or right. Moving is also available with Alt+Arrow when focused.
- **Blocks:**
  - Toolbar: add table, chart or crosstab.
  - Per-block menu: edit title, width (full/half/third), move up or down, remove, settings (sort fields and direction, top N, crosstab totals, chart type).
  - Layout is a CSS grid with 6 columns: full = 6, half = 3, third = 2.
- **Filters:**
  - A filter bar above the canvas holds report filters and prompts. Each block has its own filter zone.
  - The filter editor picks the operator (limited to those valid for the dimension's kind) and the values.
  - For text and boolean dimensions, values are picked from a checklist loaded by a dimension-only query (`limit 500`, ascending; a note if there are more). Numbers and dates use inputs.
  - Marking a report filter as a prompt adds a label and a required checkbox.
- **Save:**
  - Save sends the current revision. On 409 `stale_revision` it offers to reload (losing changes) or keep editing.
  - `invalid_report` problems are shown on the offending chips.
- **Unsaved changes:**
  - `main.tsx` moves to `createBrowserRouter([{ path: "*", element: <App /> }])` with `RouterProvider`. App's descendant `<Routes>` keep working unchanged.
  - The builder uses `useBlocker(dirty)`, which covers links, menus, programmatic navigation and back/forward, and shows a confirm dialog. `beforeunload` covers reloads and tab closes.
  - Test helpers move from `MemoryRouter` to `createMemoryRouter` the same way.
- **Route guard:** `/reports/:id/edit` and `/reports/new` are wrapped in the existing `RequireRole` (editor), so a viewer opening the URL sees the not-authorised page.

### D8. Viewer and URL state

- `/reports/:id` shows the prompt bar (when there are prompts), then the blocks.
- **Prompt answers** live in the query string as `?p.<filterId>=<json>`. The value is a JSON array of values (for example `p.f1=[2024]`), or `null` to clear an optional prompt.
  - Each answer is parsed, then checked with the same kind and arity rules as filters (`validateAnswer(filter, values, model)`).
  - Answers that are malformed, of the wrong type or wrong arity, or for unknown prompt ids are ignored. A notice lists the ignored prompts.
- "Apply" writes the answers to the URL with `replace`. Defaults apply when a prompt has no URL value.
- Editors see Edit, Duplicate and Delete in the header.

### D9. Testing

- **`packages/report`** unit tests:
  - validation codes;
  - `blockQueries` for each block type, including filter merging, prompts (required, optional, defaults) and totals specs;
  - drill (field replacement in every role, ancestor filters, stop at the finest level, null not drillable);
  - pivot (null keys, column cap, sort order, totals lookup);
  - chart shaping caps.
- **Correctness against the engine:**
  - A test in `packages/report` runs `blockQueries` → `compile` against the small retail sample (via `@quackui/query` dev dependency fixtures). Crosstab row, column and grand totals for several measure types must equal the engine's coarser-grain values: distinct count (which differs from the sum of cells), average, and the semi-additive on-hand stock.
  - A drill test checks that Quarter → Month with Year in the row returns only that year's months.
  - A truncation test (tiny `maxRows`) checks that `incomplete` is set for the pivot and the chart.
- **API integration** (`apps/api/test/reports.test.ts`):
  - CRUD by role (viewer 403 on writes; editor allowed), CSRF, `name_taken`;
  - `stale_revision`, `invalid_report` with problems, duplicate naming;
  - `model_in_use` on model delete, and the default definition.
- **Web** (happy-dom, mocked API):
  - reports list by role, create flow;
  - builder adding fields via "Add field" menus, refusing a measure on rows, pie rule, save with stale revision;
  - viewer prompts gating blocks, URL answers (malformed, wrong type, cleared, default replaced), refresh bypass semantics;
  - a viewer opening the builder URL sees not-authorised; back navigation from a dirty builder asks to confirm;
  - drill and breadcrumb;
  - chart SVG and hidden table output; crosstab rendering with totals;
  - unsaved-changes confirm.
- **E2E:**
  - An editor builds "Sales overview" on the Retail model with a table (Category, Net amount, top 5), a column chart (Year × Net amount) and a crosstab (Category × Year with totals), then saves.
  - A viewer opens it, answers a Year prompt, and drills Year → Quarter.
  - One test uses real HTML5 drag-and-drop from the field tree.
- **Smoke:** create a report via the API on the smoke model, `GET` it, delete it.

## Risks / Trade-offs

- **HTML5 drag-and-drop is awkward in tests and on touch devices.** Every drop zone has the "Add field" menu path. Unit tests use it; e2e covers one real drag.
- **Many blocks mean many queries.** At most 20 blocks, each up to 4 queries (crosstab totals). The engine's queue and cache bound the load, `busy` shows per block with a retry, and identical specs are de-duplicated.
- **Hand-rolled charts can look basic.** The four types are deliberately simple, and accessibility (hidden table, titles) is built in. A library can replace the renderer later behind `chartData`.
- **Model edits can break saved reports.** Save validation catches this on the next edit; the viewer shows the engine's `invalid_query` problem per block until an editor fixes it.
- **Drill picks the first hierarchy containing a dimension.** Models rarely put one level in two hierarchies, and the choice is deterministic.

## Migration Plan

- Migration `0005_reports.sql` is additive. Model deletion gains a check that only affects models with reports, and none exist before this change.
- Rollback: drop the table. Nothing else depends on it until change 5.

## Open Questions

- None. Out-of-scope items are listed in the proposal.
