# Proposal

## Why

QuackUI looks like a SaaS dashboard: a sidebar of pages, and each screen with its own layout and its own place for actions. In a reporting tool, people work on several reports, models and runs at once. They should be able to keep them open side by side and find commands in the same place every time. The Version 2 journeys prototype (canvas "QuackUI desktop — journeys prototype") was reviewed and agreed. It defines one consistent desktop-suite model to replace the sidebar app.

## What Changes

- **BREAKING (UI)**: The sidebar and page header are replaced by a desktop window:
  - a dark title bar with search and an account menu;
  - an Office-style **ribbon** with clickable tabs (Home, Insert, Layout, View);
  - **contextual tabs** that appear only for a selection (Chart tools, Table tools, Crosstab tools, Join tools);
  - a **status bar**.
- **File (backstage)** replaces navigation. It has Home, New, Reports, Models, Sources, Runs, Users (admins) and Account.
  - Every list page is a list with a preview pane.
  - Every File page has "Back to <document>" (also Esc) while documents are open.
- **Workspace** built on dockview. Reports, models, sources and runs open as **document tabs** that stay open across navigation and can be split, maximised and closed.
  - Side and bottom panes are dockview groups that follow the active document: Fields/Outline on the left, Properties on the right, History/Schedules/Log at the bottom.
- A **Reading | Editing** switch sits at the right of the ribbon tabs.
  - Reading always shows the last saved revision.
  - Leaving Editing with unsaved changes (switching to Reading, closing the tab, signing out, reload) asks Save / Don't save / Cancel. Switching between open tabs keeps edits without asking.
- **Run now** opens the run as a document tab that updates live. **History** and **Schedules** become tabs of the report's bottom pane. Editing one schedule is a small dialog.
- **Role-aware chrome**:
  - Viewers get Reading only, with no New, Edit or Users.
  - Editors get a view-only model document.
  - The default-password message bar shows on every screen until the password is changed.
- **Home** gains:
  - start tiles;
  - recent documents, with "Reopen last session";
  - a "Needs attention" list (models needing review, missing or errored sources);
  - recent runs;
  - first-run states while sample data is preparing or has failed.
- **New proposals** taken from the prototype:
  - global search and command palette (Ctrl K);
  - "Next to check" in the model draft;
  - a model's "Used by" list;
  - a Delete model action in the UI. The API and its `model_in_use` refusal already exist.
- Existing URLs keep working. Backstage pages and documents each get a stable address, so links, the sign-in redirect and the browser's back and forward buttons still work.

## Capabilities

### New Capabilities

None. The window, ribbon, panes and document model are the app's frame, so they belong to the existing `app-shell` capability.

### Modified Capabilities

- `app-shell`: replaces primary navigation with File + workspace. Adds the ribbon, document tabs, docked panes, the mode switch, the unsaved-changes guard, Home, search, and persistent message bars. Account moves into File. The sample-data status and the Users screen move into File pages.
- `reports`: the builder, viewer and Reports screens become report documents and a File › Reports list with preview. Zoom moves to the status bar. Builder feedback leaves Editing through the shared guard.
- `report-runs`: Run now opens a live run tab. History and Schedules are docked panes in the report document. The run page becomes a run document with SQL and Log panes.
- `semantic-models`: the Models screens become File › Models with preview (status, what changed, used by), a model document (view only for editors and viewers) and a draft document, with Next to check. Delete model gets a UI.
- `data-sources`: the Sources screens become File › Sources with preview, plus a source document for the full table and column detail.

## Impact

- **apps/web**: new `shell/` (window chrome, ribbon, File/backstage, workspace on dockview, panes, status bar, dialogs, command palette, session store). Every page in `src/pages` is re-hosted as a File page or a document. Many component tests need updating.
- **Dependency**: `dockview-react` (and its CSS) in `apps/web`.
- **apps/api** and **packages/shared**: no changes. Model delete (with 409 `model_in_use`) already exists. Reports already carry their model, so "Used by" is computed from the reports list.
- **e2e**: every Playwright journey has to follow the new window (selectors for File, tabs, ribbon).
- **Not changed**: query engine, report definitions, runs, schedules, auth and storage.
