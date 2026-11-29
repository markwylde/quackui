# Tasks

## 1. Layers

- [x] 1.1 Isolate each block's layer on the canvas (`Canvas.tsx`) and in every `ReportLayoutView` layout; verify with component tests that each wrapper is isolated
- [x] 1.2 Draw the drag message above all blocks, at the same place as before; pointer-transparent and correct at any zoom; verify with a component test that it is outside the block's frame, in page coordinates

## 2. Browser coverage

- [x] 2.1 Add an e2e test that overlaps a table and a crosstab and checks by hit testing that the front block owns the overlap (header included) in Editing and Reading, and after Send to back, and in a sectioned report's first and later sections, and that a scrolled header stays above its rows; capture light and dark screenshots
- [x] 2.2 Run `scripts/e2e.sh` and verify it passes

## 3. Integration

- [x] 3.1 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh` and verify all pass
- [x] 3.2 Run `openspec validate isolate-report-block-layers --strict` and verify it passes
