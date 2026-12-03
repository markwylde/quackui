# Design

## Where a table lives

A field folder belongs to one table (`buildFolders` already picks the table of the folder's first item). The table's alias maps to a model source binding, which now carries `sourceLocation` and `sourcePath`. Its directory segments are the directories of `sourcePath` for `data` sources, and `["uploads"]` for uploads. Without a binding or path (older clients, drafts) a folder has no directory and stays at the top level.

## Dropping shared directories

The longest prefix of directory segments shared by every placed folder is removed. If nothing is left for any folder, the pane renders exactly as before.

## Tree

Directory nodes are keyed `dir:<segments joined by />` and use the existing collapsed set and storage key, so they are remembered per model on this device. Within a level, directory nodes come first (natural, case-insensitive name order), then table folders in their existing order (facts first, then by label). Calculations stay at the top. A directory row shows a folder icon and `name/`.

## API

`VersionSource` gains optional `sourceLocation` and `sourcePath`. The model endpoints that return version sources select `s.location` and `s.relative_path` from the joined sources row. Anyone who can use a model can already list the sources behind it, so no new data is exposed.
