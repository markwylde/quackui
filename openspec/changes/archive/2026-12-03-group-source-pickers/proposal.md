# Proposal

## Why

File › Sources now groups sources into folders from the data folder's directories (#120), but the places that pick sources for a model still list bare file names. With a lake layout, files with the same name in different directories (`country=BE/companies.parquet`, `country=LU/companies.parquet`) can't be told apart, and long lists are hard to scan.

## What Changes

- New › Model lists its source checkboxes under the same nested folders as File › Sources, with uploads under `uploads/`. Folders here are headings only: they don't collapse.
- In the model editor, the **Attach another source…** and **Replace source…** menus group their options by directory, one group per folder labelled with its path (`data/silver/dnb/`, `data/`, `uploads/`), in the same order as File › Sources.

## Out of scope

- Collapsing folders in the pickers, or a filter there.
- Folders on the Models page.

## Capabilities

### Modified Capabilities

- `data-sources`: adds folder grouping to the model source pickers.

## Impact

Web only: `apps/web/src/lib/source-tree.ts` gains a grouping helper; `apps/web/src/file/NewPage.tsx` and `apps/web/src/components/model/AddPanels.tsx` use it.
