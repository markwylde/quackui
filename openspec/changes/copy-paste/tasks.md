# Tasks

## 1. Clipboard model (packages/report)

- [x] 1.1 Add `clipboard.ts` with `blockCalculations(def, block)` (fields with `~agg` stripped, filters, sort, transitive calc refs, skipping `mc:`), `copyEnvelope(def, blockId, meta)` and `parseEnvelope(text)` (zod-validated, null otherwise); export from the index; verify with unit tests for round-trip, dependencies (incl. filter-only and KPI target fields) and rejected junk
- [x] 1.2 Add `preparePaste(def, envelope, { tabId, modelId, newId })` returning `{ block, calculations }` or `{ problem }` for model mismatch, tab/report limits, calc id or label clash, calc limit, chart settings byte limit and grid overflow; offset on the source tab, own size below the blocks elsewhere, converted between free-form and grid; legacy chart fix applied; verify every branch in unit tests
- [x] 1.3 Add the `paste` reducer action (block + missing calculations, atomic, re-checking limits and clashes); verify reducer unit tests that refused pastes return `def`

## 2. Builder (apps/web)

- [x] 2.1 Add a localStorage-backed block clipboard store with `useSyncExternalStore` and the `storage` event; verify with a unit test that a write from another tab updates subscribers
- [x] 2.2 Handle Ctrl/Cmd+C/X/V on keydown in ReportEditing for the active document, skipping inputs and non-collapsed text selections; paste commits in one undo step; verify with component tests for copy/paste, cut + two undos, input passthrough and selected text
- [x] 2.3 Add Copy, Cut and Paste to the block context menu, ribbon (Paste in Edit, Copy/Cut in Block) and the contextual tab, with "Nothing to paste" disabled hint; verify with component tests
- [x] 2.4 Copy images on cross-report paste via the existing GET and upload routes, refusing with the server message on failure; verify with component tests using a mocked API
- [x] 2.5 Show refusal messages (model, limits, calculation clash) via the builder notice; verify with component tests

## 3. Integration

- [ ] 3.1 Add e2e coverage: copy a chart and paste on another tab, cut and paste, paste into another report on the same model, with screenshots of the context menu and pasted result (light and dark); verify `scripts/e2e.sh` passes
- [ ] 3.2 Run lint, typecheck and `scripts/test.sh` and verify all pass

## Workflow follow-up

- Archive the change after the PR merges.
