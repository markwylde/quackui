# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- Editors build and maintain shared reports from available models. Admins can also edit reports.
- Admins manage users, connect DuckDB sources, and review and maintain semantic models.
- Viewers run shared reports, answer prompts, and explore results through drill paths.

Which role should take priority when their needs conflict remains open.

## Product Purpose

QuackUI gives teams self-service reporting on their own DuckDB files. An admin can turn database structure into a reviewed business model, an editor can assemble tables, crosstabs, and charts on a canvas, and a viewer can use the shared report in a browser.

## Positioning

QuackUI is a self-hosted report builder for DuckDB. It drafts semantic models from database structure and data, explains its confidence, and requires review of uncertain items. Report authors work with model fields and report blocks. For queries spanning multiple fact tables, QuackUI aggregates each fact independently before combining the results at the requested dimensions.

## Operating Context

- Teams run QuackUI with Docker Compose. Admins can use DuckDB files discovered in the mounted data directory or upload files through the app. QuackUI opens source databases read-only.
- Admins save numbered model versions. Changes to source structure or availability can put a model into **Needs review**.
- Editors choose a single model per report. The report builder pairs a field tree with a canvas and properties panel. Reports support free-form and grid layouts.
- Viewers open team-shared reports in the browser. Prompt answers can be bookmarked in the URL. Drill changes apply to the current view.

## Capabilities and Constraints

- Preserve the product vocabulary: source, model, dimension, measure, hierarchy, report, block, crosstab, prompt, and drill.
- Report and block filters have distinct scopes. A required prompt without an answer or default holds the affected results until it is answered.
- Aggregation follows model semantics. Crosstab totals are calculated by the query engine so averages, distinct counts, and snapshot measures retain their meaning at the total level.
- The editor explains invalid drops and detects conflicting saves. The report viewer preserves the authored arrangement where space allows and stacks blocks in reading order on narrow screens.

## Evidence on Hand

- Deterministic retail and web analytics sample databases exercise the modeling and reporting workflows. See [sample data documentation](../../packages/seed/README.md).
- The [reports specification](../../openspec/specs/reports/spec.md) defines builder and viewer behavior. The [repository README](../../README.md) documents setup, roles, sources, and models.

## Product Principles

- Give admins enough evidence to review inferred joins and aggregation rules before publishing a model.
- Let editors build reports with business fields and show where each field can be used.
- Keep report results consistent with the model when users filter, drill, or change the level of aggregation.
- Give viewers a clear path from opening a shared report to answering its prompts and understanding its results.

## Accessibility & Inclusion

- Provide a keyboard-accessible way to add fields anywhere the report builder offers a field drop zone.
- Provide a text equivalent of the data shown in charts.
