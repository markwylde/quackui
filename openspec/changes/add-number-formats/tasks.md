# Tasks

## 1. Contract

- [x] 1.1 Add `parsePattern` (restricted grammar, problem messages, quoted XLSX re-emission) and `inheritsFormat(aggregation, own)` in `packages/shared`; verify with unit tests for every grammar rule, refusal and the count rules in the value-formats spec
- [x] 1.2 Extend the column format union with currency, compact and custom (exported as `ValueFormatSchema`/`ValueFormat`, `ColumnFormat` kept as an alias), validating currency codes and patterns; verify with schema tests that old formats still parse and invalid ones are refused
- [x] 1.3 Add optional `format` to `DimensionSchema`, `MeasureSchema` and `ResultColumnSchema`, and `fieldFormats` to `CrosstabBlockSchema` and `ChartBlockSchema`; verify with schema tests
- [x] 1.4 Add the `valueFormats` write feature to `WRITE_FEATURES`, `writeFeaturesUsed` and `modelWriteFeaturesUsed`; verify with shared write-feature tests and API tests that a client without it gets 409 `unsupported_write_features` saving over a report with a currency column and a model with a default, and the stored definition is unchanged

## 2. Model defaults

- [x] 2.1 Attach inherited model default formats to compiled result columns in `packages/query` (dimensions, measures, refs per D5, none for calculations) and bump `ENGINE_VERSION`; verify with query compile tests for each case including a row-count measure's own default
- [x] 2.2 Copy `format` through share-link result columns in `apps/api/src/share/view.ts`; verify with a share view API test
- [x] 2.3 Add a model validation problem for a dimension default that does not fit its kind; verify with a catalog validation test and an API test that saving it is rejected with 400
- [x] 2.4 Verify defaults survive re-inference and model merge with catalog and model-merge tests

## 3. Rendering and editing in `packages/report`

- [x] 3.1 Render currency, compact and custom in `formatValue` (minus before literals), and add `blockFieldFormat`/`effectiveFormat` helpers; verify with format tests for every value-formats scenario (English locale)
- [x] 3.2 Use effective formats in crosstab cells, totals and row/column headers, chart point text and category/series labels; verify with report package tests
- [x] 3.3 Use the effective format for threshold units in `thresholdText` and rule descriptions; verify with a conditional test for a Percent model default
- [x] 3.4 Carry formats through Turn into (`turn.ts`, table `format` ↔ `fieldFormats`), aggregation change and field replace/remove (`edit.ts`), prune keys of removed fields, and drop the drilled field's format in `applyDrill`; verify with turn, edit and drill tests for each reports-spec scenario

## 4. Exports

- [x] 4.1 Map currency, compact and custom to XLSX `numFmt` (D7), and apply effective formats to table columns, crosstab cells/totals/row headers, crosstab column header text and chart sheets in `packages/export`; verify with export document and file tests (currency, custom on crosstab, compact, Month header, CSV unchanged)

## 5. Web

- [x] 5.1 Build a shared Format control (kinds by value kind, currency select, decimals, custom pattern with preview and problem text, "Automatic (…)" naming the model default); verify with component tests
- [x] 5.2 Use it in Properties for table columns, crosstab fields and chart fields (writing `fieldFormats`), one undo step without re-query; verify with Properties tests
- [x] 5.3 Use effective formats in TableView, CrosstabView, PrintTable, PrintCrosstab (headers too), the ConditionalEditor threshold units, legacy charts (tooltips, data labels, value axis per D6) and template chart tooltips; verify with view and chart runtime tests
- [x] 5.4 Add Format to dimension and measure properties in the model editor, clearing a dimension default when its kind changes; verify with model editor tests
- [x] 5.5 Let browser commands read and set `fieldFormats` and every format kind (blocks, columns, model items), with help text and command coverage updated; verify with browser command tests
- [x] 5.6 Extend the e2e suite: set a model default currency on a measure, see it in a table, override it in a crosstab, and capture screenshots (light and dark); verify with `scripts/e2e.sh`

## 6. Integration

- [x] 6.1 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh` and verify all pass

## Workflow follow-up

- Archive the change after the pull request is merged.
