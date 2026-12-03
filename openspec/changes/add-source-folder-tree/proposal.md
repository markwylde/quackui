# Proposal

## Why

File › Sources is a flat list. A data folder laid out like a lake (`gold/company/country=LU/…`, `silver/dnb/country=BE/…`) turns into one long list sorted only by the grey path line. Twenty files are hard to scan; a few hundred are unusable. Reports have folders; sources don't (issue #120).

## What Changes

- File › Sources shows a folder tree built from each source's relative path. Every directory gets one collapsible row (`silver/`, `silver/dnb/`, `silver/dnb/country=BE/`) with its file count and total size, counting files in nested folders.
- Files sit under their directory, with today's columns. Files at the top of the data folder stay at the top level.
- Uploaded files sit in their own top-level `uploads/` folder.
- Each user's expanded and collapsed folders are remembered in their browser.
- The name filter keeps matching files and shows their parent folders, expanded.
- Folder rows can be selected; the preview shows the folder's path, file count and size.

No API or database change: the directories on disk are the folders, so moving a file on disk moves it in the UI.

## Out of scope

- Folders on the Models page.
- Matching a moved file to its old `missing` source by fingerprint.
- Permissions per source folder.

## Capabilities

### Modified Capabilities

- `data-sources`: adds a folder tree to the Sources screen.

## Impact

Web only: `apps/web/src/file/SourcesPage.tsx`, a pure tree helper in `apps/web/src/lib`, and small additions to the shared `DataGrid` for tree rows. Browser commands keep listing source IDs.
