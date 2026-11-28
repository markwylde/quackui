# Design

## Context

Filters are `{ field, op, values }` with string, number or boolean values; prompt answers are value arrays carried in the URL and stored on runs and schedules. Date values compare calendar days in UTC. The cache key hashes the normalised spec. Runs call the engine once per block part.

## Goals / Non-Goals

**Goals:** no new answer or URL shape; one pure resolver shared by the browser preview and the server; consistent dates within a refresh or run.

**Non-Goals:** fiscal calendars, other week starts, hour or minute windows, future periods, relative bounds on `lt`/`gt`, period comparison (such as against last year), time-zone conversion of timestamp data.

## Decisions

### D1. A period is one string value
`op: "in_period"`, `values: [token]`: `today`, `yesterday`, `this:month`, `previous:quarter`, `last:30:day`, `todate:year`, `range:2026-01-01:2026-03-31`. Defaults, answers, URLs, and run and schedule storage need no new type. Alternative considered: a structured `period` object, which would change every answer shape.

### D2. The engine resolves
Add `QuerySpec.timeZone?`; the server holds the clock. `normalise()` runs before field resolution and doesn't know field kinds, so it leaves `in_period` alone. `resolve()` validates it first (a date dimension and one valid token). `plan()` then replaces it with a `between` on the resolved dates, and `compile` returns that canonical spec, which feeds both SQL and the cache key. `resolvedPeriods` is never cached: it is attached from the current request on every read, so a plain `between` and an `in_period` may share rows without sharing descriptions. The public API accepts no instant. The run service passes an internal `asOf`. A batch takes one `asOf`, and its specs must name the same zone. Initial loads, lazy loads, drills and retries are separate requests and can straddle midnight. The client keeps the view's resolved dates. When a response disagrees, it holds it back, re-queries every loaded data block as one batch, drops other cached results of the view and swaps them together. If that batch fails, old results and dates stay and an error offers retry.

### D3. UTC data days
Timestamp comparison stays in UTC: a Sydney "today" selects the UTC day carrying Sydney's current date. The filter editor says so. Converting data into the zone would change existing filter semantics and needs per-column zone knowledge that models lack.

### D4. Storage
`definition.timeZone?`, absent meaning UTC. A new migration adds `period_zone`, `as_of` and `resolved_periods` to runs. Zones are validated as schedules validate them.

### D5. Prompts
An `in_period` prompt's answer is one token. Other operators cannot take tokens.

### D6. Named write features
Older clients' schemas strip unknown keys, so a save could silently change a report. Create and update requests gain `writeFeatures: string[]`, the features the client can round-trip. The API derives the features used by the stored and the submitted definitions; any one not declared gives 409 `unsupported_write_features` with `missing`. The stored definition is inspected as raw JSON, before schema parsing. Names don't depend on apply order. This change adds `relativeDates` (an `in_period` filter or `definition.timeZone`); later changes add names. `chartWriteVersion` stays and is checked separately. Alternative considered: one increasing integer, which can't say which features a client knows. Bump `ENGINE_VERSION`. This change replaces the `query-engine` Filters requirement in full.

### D7. Export, delivery and alerts
A live export takes one `asOf` for all its queries. The request may include the dates the screen shows, only for comparison: if they differ the export carries a notice. Client dates are never used to query. XLSX's information sheet and the PDF header list periods, zone and dates. Run export and run PDF use recorded dates (passed in the renderer payload), and Print uses the dates on screen. Delivered files come from the run. Data-carrying messages state the dates; link-only messages don't, because periods can be prompt answers. A moving period doesn't reset an `on_change` alert's last known outcome.

## Risks / Trade-offs

- [UTC data days versus zone days can surprise users with timestamp data] → help text and displayed dates.
- [A delayed run uses a later date than its scheduled turn] → resolution is at execution by design, and the recorded dates make it visible.

## Migration Plan

The migration only adds nullable columns; older runs show no period dates.
