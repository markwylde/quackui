# Design

## Tree

A pure helper builds the tree from the source list:

- A data source's folder is the directory part of `relativePath`, split on `/`. Each prefix is a folder node (`silver`, `silver/dnb`, `silver/dnb/country=BE`).
- Every upload goes into one top-level `uploads/` folder, whatever its stored relative path.
- Folder IDs are namespaced so a data directory called `uploads` never merges with the uploads folder: `folder:data/<path>` and `folder:uploads`.
- Order inside a folder: subfolders, then files, each by name in natural, case-insensitive order. At the top level the order is data folders, then top-level data files, then `uploads/`.
- A folder's count and size total every source below it, nested folders included, whatever its status. A null size counts as 0; a folder whose sources all have no size shows "—".
- Only sources create folders. A source that goes `missing` keeps its folder until it is deleted, so a moved file shows in its new folder and, as `missing`, in its old one (matching the two is out of scope).

The helper flattens the tree into rows given the collapsed set and an optional filter. The filter matches a source's name and relative path, as today, so `silver` or `country=BE` finds every file below that directory. With a filter, only matching sources and their ancestor folders are kept, every kept folder is shown expanded, and folder counts and sizes cover the matching sources only. While filtering, folders cannot be collapsed (the chevron is disabled and Left only moves to the parent folder) and the saved collapsed state is left alone, also when the filter is cleared with a file selected.

## Remembering state

Collapsed folder IDs are stored in `localStorage` under `quackui.sources.collapsed.<userId>`, like the model field tree's collapsed folders. Folders are expanded by default, so new directories show their files. IDs for folders that no longer exist stay in storage and are harmless; nothing is pruned, so a loading or empty list never wipes the state. Storage errors are ignored.

## Grid

`DataGrid` stays one table. Rows become a union of folder and source rows. Additions, used only when passed:

- `rowAttrs` adds `aria-level` and `aria-expanded` per row; with it the table gets role `treegrid`.
- `onRowKey` lets the page handle a key before the default Up/Down/Enter handling. Keys with Alt, Ctrl, Meta or Shift are left to the browser. Right expands a collapsed folder or moves to its first child; Left collapses an expanded folder, or moves to the parent folder. Enter and double-click toggle a folder and open a source.
- Clicking a folder's chevron toggles it; clicking the row selects it. `DataGrid` scrolls the selected row into view once it appears, so a revealed file is shown.

The name cell indents by depth. A folder row shows a chevron, a folder icon, its name with a trailing `/`, and `N files` under it; Size shows the total. Other columns stay empty. A file's sub line no longer repeats its path (the tree shows it); it shows the reason only for `missing` and `error` sources.

## Selection

`useSelected` is given the visible source IDs, then visible folder IDs, then sources in collapsed folders, so the default selection is still the first visible source (or folder) and a hidden source stays selectable. When the selected source is inside a collapsed folder (an upload, a `?selected=` link, a browser command), its ancestor folders are expanded and saved. Collapsing a folder that hides the selected source selects that folder instead. A selected folder previews its path (`data/silver/dnb/` or `Uploads`), file count and total size.

## Browser commands

`workspace.listState` keeps returning source IDs only: every source that matches the filter, in tree order, including those in collapsed folders, so `workspace.selectRecord` can reach them (selecting one expands its folders). `selected` is null while a folder is selected; `workspace.inspect` keeps reporting `?selected=`, which is then the folder ID.
