# Proposal

## Why

File › Sources and the model source pickers group sources by the data folder's directories (#120, #123), but the Fields pane in the report editor still lists one flat folder per table. In a model built over a lake (`silver/dnb/country=BE/…`, `gold/company/country=LU/…`), tables from different directories sit side by side, and tables with the same name can't be told apart.

## What Changes

- The Fields pane, in the report editor and on a model's page, nests each table's field folder under the directories of the file it comes from, using the same order and names as File › Sources (`silver/` › `dnb/` › `country=BE/`, `uploads/`).
- Directories shared by every table of the model are left out, so a model whose files all sit in one directory looks as it does today.
- Directory folders collapse like table folders, and are remembered the same way.
- Each source in a model version's source list now includes its location and relative path, so the Fields pane can place tables without listing every source.

## Capabilities

### Modified Capabilities

- `reports`: the Fields pane groups table folders by source directory.

## Impact

`packages/shared` (`VersionSource` gains optional `sourceLocation` and `sourcePath`), `apps/api/src/models/routes.ts` (selects them), `apps/web/src/components/model/FieldTree.tsx` and its two callers.
