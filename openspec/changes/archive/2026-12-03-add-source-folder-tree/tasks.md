# Tasks

## 1. Tree

- [x] 1.1 Add a pure source-tree helper in `apps/web/src/lib/source-tree.ts`: folders from relative paths and uploads, totals (null sizes), natural ordering, flattening with collapsed folders and a filter on name and path, ancestor lookup. Unit-test nesting, top-level files, the `uploads/` folder beside a data directory named `uploads`, totals across nested folders, missing sources keeping their folder, collapsed folders, and filtering that keeps ancestors, matches folder paths and counts matches only.

## 2. Sources page

- [x] 2.1 Extend `DataGrid` with optional tree row attributes and a per-row key handler. Test that other lists keep role `table` and their keyboard behaviour, and that `treegrid`, `aria-level` and `aria-expanded` appear only when passed.
- [x] 2.2 Render the tree on File › Sources: folder rows with chevron, count and size, indented files, toggling by click, Enter, double-click and Left/Right, collapsed state remembered per user, folder preview, selection moving to a folder that hides it, and a hidden selected source expanding its folders.
- [x] 2.3 Keep browser commands on source IDs: `listState` lists every matching source including collapsed ones, `selectRecord` expands folders, `inspect` reports a null selection for a folder.
- [x] 2.4 Extend `apps/web/src/sources.test.tsx`: folders and totals, collapse and reload, per-user storage, filter showing parents and leaving saved state alone, uploads folder, keyboard, folder preview, upload into a collapsed `uploads/`, `?selected=` into a collapsed folder, and the existing upload and selection behaviour.

## 3. Checks

- [x] 3.1 Add a Playwright check that the sample sources appear under `samples/` and uploads under `uploads/`, collapse survives a reload, and capture light and dark screenshots.
- [x] 3.2 Check the README's Sources description still matches, and mention folders.
- [x] 3.3 Lint, typecheck and tests pass.
