# Tasks

## 1. Foundations

- [x] 1.1 Add `dockview` to `apps/web` and import its CSS. Verify `scripts/bun.sh install` and `scripts/bun.sh run typecheck` pass.
- [x] 1.2 Visual tokens (D9): light and dark palette CSS variables for the title bar, File menu, ribbon, panes and status bar; dockview theme mapped onto them; the colour-blind-safe chart series palette. Verify that the existing theme tests pass and that the dark class switches the variables.
- [x] 1.3 Workspace store `shell/workspace.ts` (D1): open, activate, close, reorder, mode, dirty, recent history, per-user persistence (versioned `v: 1`), last session saved on sign-out. Verify with unit tests for each operation, including unknown-version and corrupt storage.
- [x] 1.4 Document registry `shell/documents.tsx` (D3): kinds, URL builders, `canEdit(user)`, icons. Verify that unit tests cover URL round-trips and role rules (viewer can't edit a report; editor can't edit a model).

## 2. Window chrome and routing

- [x] 2.1 `TitleBar`:
  - logo → File › Home;
  - quick Save/Undo/Redo, shown in Editing only;
  - search trigger;
  - sample-data indicator;
  - role badge;
  - user name → Account.

  Verify with component tests for each role and mode.
- [x] 2.2 `Ribbon` (D4), driven by `useRibbon`:
  - File button and clickable tablist;
  - groups and labelled commands;
  - disabled commands with a reason tooltip;
  - a contextual tab that is auto-selected and removed on clear;
  - the Reading | Editing switch, or "Reading · view only".

  Verify with tests for tab switching, keyboard arrows, the contextual tab lifecycle and the view-only label.
- [x] 2.3 `StatusBar` (facts plus Fit/Actual size/zoom slot) and `MessageBar` (default-password bar with Change password → File › Account). Verify with tests showing that the bar renders on a File page and in the workspace for a `mustChangePassword` admin.
- [x] 2.4 `RouteSync` and the new route table (D1):
  - File routes;
  - document routes;
  - `?selected=`;
  - legacy redirects (`/`, `/reports/:id/schedules`, `/account/password`, `/admin`);
  - not-found;
  - not-authorised for `/admin/users` and edit routes;
  - sign-in landing on `/home` with `next` preserved.

  Verify with an updated `app.test.tsx` that covers each route and redirect.
- [x] 2.5 `Workspace` on dockview (D2):
  - document panels with `renderer: "always"`;
  - `pane:left`, `pane:right` and `pane:bottom` with default sizes;
  - `PaneSlot` portals;
  - empty panes hidden;
  - `PaneHeader`;
  - View-tab toggles;
  - layout persisted with a fallback to the default on error.

  Verify with `TestShell` unit tests for slot and visibility logic, and with typecheck.
- [x] 2.6 Unsaved changes guard (D5): `confirmLeave` dialog (Save / Don't save / Cancel), wired to the mode switch, tab close, sign-out and `beforeunload` (Reopen last session is only offered with no documents open, so it never has unsaved work to ask about). Verify with unit tests for each path, and that Cancel keeps the edits.
- [x] 2.7 Replace `AppLayout` with the desktop window (File view vs workspace, workspace kept mounted while File is shown). Escape and "Back to <doc>" return to the active document. Verify with tests showing that File → Back keeps a dirty document's state.

## 3. File pages

- [x] 3.1 `ListPreview` and `FileMenu`:
  - role-aware items;
  - Back;
  - Sign out;
  - filters;
  - keyboard selection;
  - Enter/double-click to open.

  Verify with tests for viewer, editor and admin menus and for keyboard open.
- [x] 3.2 File › Home:
  - start tiles by role;
  - recent documents and Reopen last session;
  - Needs attention;
  - recent runs;
  - first-run states for preparing and failed samples (overall status and reason; the API has no per-file progress or retry);
  - empty states.

  Verify with tests for each state.
- [x] 3.3 File › New: a report (name and model, which creates and opens Editing on an empty page); for admins also a model (pick sources, which opens a draft document). Verify with a test that creating "Sales overview" opens its document in Editing.
- [x] 3.4 File › Reports: list with a model filter, and a preview (blocks, prompts, schedules, recent runs, and actions by role: Open, Run now, Edit, Duplicate, Delete with confirm). Port the `reports.test.tsx` list tests.
- [x] 3.5 File › Models: list with status and used-by count; preview showing what changed or broke, used by, and versions; Delete, disabled with a count while used, and closing the open tab on delete. Port `models.test.tsx` and add delete tests.
- [x] 3.6 File › Sources: list with status and reason; preview with tables; admin-only Rescan, Upload and New model. Port `sources.test.tsx` and add the viewer-actions test.
- [x] 3.7 File › Runs: list with report and status filters, paging and live refresh; preview with answers, block outcomes, failure reason, and Open run / Run again. Port `runs.test.tsx` list tests.
- [x] 3.8 File › Users (admin): list and preview with role, disable/enable and reset; Add user dialog; last-admin actions disabled with the reason; server errors shown inline. Port `users.test.tsx`.
- [x] 3.9 File › Account: profile, change password (inline errors), and theme Light / Dark / System preview cards. Verify that `ChangePasswordPage` tests are ported and a theme choice test passes.

## 4. Documents

- [x] 4.1 Report document in Reading (from `ReportViewPage`):
  - prompt bar;
  - the page at Actual size, never scaled up;
  - Home tab: Run now, Refresh, Schedules, Edit, Duplicate, Delete by role;
  - status bar facts;
  - drill breadcrumb.

  Port the viewer tests in `reports.test.tsx`.
- [x] 4.2 Report document in Editing (from `ReportBuilderPage`):
  - Fields and Outline in the left pane, Properties in the right pane;
  - Home, Insert (with block count), Layout and View tabs;
  - Table, Chart and Crosstab tools contextual tabs;
  - zoom (Fit) in the status bar;
  - `useBlocker` replaced by the guard;
  - New report shows a "Not set up yet" block.

  Port the builder tests, and add tests for Insert › Crosstab and switching to Reading with unsaved changes.
- [x] 4.3 Report bottom pane: History (runs for this report) and Schedules (list; for editors, add/edit/delete via `ScheduleDialog` with the next three run times; viewers read-only), from `SchedulesPage`. Port the schedule tests and add the viewer read-only test.
- [x] 4.4 Run document (from `RunPage`): live progress per block while queued or running, Cancel only then, snapshot results, SQL pane (right) and Log pane (bottom). Run now opens it as a tab next to the report. Port `runs.test.tsx` detail tests and add live-progress and Run-now-opens-tab tests.
- [x] 4.5 Model document (from `ModelDetailPage`): field tree in the left pane, measures with aggregation, joins, versions and used-by. View only for editors and viewers, with New report on this model. Verify with tests for the editor view-only state and the needs-review explanation.
- [x] 4.6 Model draft document (from `ModelWizardPage`, new and edit):
  - To check first, with filters;
  - Accept / Change / Remove;
  - Next to check (F8);
  - Properties pane and Join/Measure/Dimension tools tabs;
  - Save model disabled with the remaining count;
  - status bar count.

  Port the wizard tests and add the F8 test.
- [x] 4.7 Source document (from `SourceDetailPage`): tables, columns with key markers and FK targets, relationships, error reason. Port the source detail tests.
- [x] 4.8 Remove the old pages, `AppLayout` and `ComingSoon` routes they replaced. Verify with no unused-export lint errors and `scripts/bun.sh run typecheck`.

## 5. Search and polish

- [x] 5.1 Command palette (D8, Ctrl/Cmd+K): reports, models, sources, fields of the active model, and current ribbon commands, grouped; Enter opens or runs. Verify with a test where "sales ov" + Enter opens Sales overview.
- [x] 5.2 Inactive documents pause their polling (except running runs); soft limit of 12 tabs closes the oldest clean tab. Verify with store and query-option unit tests.
- [x] 5.3 Narrow screens (<768px): one document with panes as overlays. Verify in an e2e viewport check.

## 6. Integration

- [x] 6.1 Rewrite the Playwright journeys in `e2e/tests` for the new window:
  - sign in;
  - File pages;
  - open, split and close tabs;
  - the save guard;
  - Run now live tab;
  - schedules dialog;
  - model draft review;
  - viewer and editor role gating;
  - dark theme.

  Verify that `scripts/e2e.sh` passes.
- [x] 6.2 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck`, `scripts/test.sh` and `scripts/smoke.sh`; all pass.
- [x] 6.3 Screenshot the main journeys in light and dark and compare them against the V2 prototype boards; fix material differences.

## Workflow follow-up

- Archive the change once it is reviewed and merged.
