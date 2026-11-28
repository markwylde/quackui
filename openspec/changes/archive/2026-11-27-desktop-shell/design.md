# Design

## Context

The web app (`apps/web`, React 19 + react-router 7 + TanStack Query + Tailwind 4) is a router of full pages inside `AppLayout`, which provides a sidebar and header. Each page owns its whole layout and its own toolbar:

- `ReportViewPage`
- `ReportBuilderPage`: full screen, its own toolbar, `useBlocker` guard, undo history
- `RunPage`: polls while running
- `SchedulesPage`
- `ModelDetailPage`
- `ModelWizardPage`: create and edit review
- `SourcesPage` and `SourceDetailPage`
- `ReportsPage`, `ModelsPage`, `RunsPage` and `UsersPage`
- `ChangePasswordPage`

The data hooks, `api.ts` and all report components (canvas, properties, blocks, charts, filters, field tree) are reusable as they are. The API already offers everything the new UI needs, including `DELETE /api/models/:id` with 409 `model_in_use`.

The agreed target is the Version 2 prototype: the canvas boards `V2*.dc.html`, and their notes on rules, roles and NEW items. The specs in this change are the contract; the prototype is the visual reference for layout, density and copy.

## Goals / Non-Goals

**Goals:**
- One window model: File for managing things, a workspace for documents, and the same chrome everywhere.
- Document state that survives switching tabs and opening File.
- Panes that are real dockview groups (resize, close, re-open, drag) and follow the active document.
- Reuse the existing report, model, run and source components. Move them; don't rewrite them.
- Keep every existing URL working.

**Non-Goals:**
- Floating or popped-out browser windows.
- Multiple windows synced between browser tabs.
- Server-side storage of workspace layout. It is kept per user per device in `localStorage`.
- Print or export.
- New report features. Anything not in the specs stays as it is.
- A mobile-first layout. Below 768px the workspace shows one document with panes as overlays; it stays usable but isn't optimised.

## Decisions

### D1. URL is the active view; the workspace store is the open set
- **The store:** `shell/workspace.ts` is a small external store (`useSyncExternalStore`). It holds the open documents `{ id, kind, ref, mode }`, their order, the active one and each document's dirty flag. It is persisted to `localStorage["quackui.ws.<userId>"]` (together with the dockview layout JSON) and also saved as "last session" when the user signs out.
- **Routes:** each document has a canonical URL:
  - `/reports/:id` (Reading) and `/reports/:id/edit`
  - `/reports/new?model=` → created via the API, then `/reports/:id/edit`
  - `/models/:id`, `/models/:id/edit` and `/models/new` (draft)
  - `/runs/:id`
  - `/sources/:id`
- **File routes:** `/home`, `/new`, `/reports`, `/models`, `/sources`, `/runs`, `/admin/users` and `/account`. `?selected=<id>` holds the preview selection.
- **Router to store:** a `RouteSync` component maps the location to the store. A document route opens or activates that document. A File route switches the window to File without closing documents.
- **Store to router:** activating a tab navigates to its URL.
- **Legacy redirects:**
  - `/` → `/home`
  - `/reports/:id/schedules` → `/reports/:id?pane=schedules`
  - `/account/password` → `/account`
  - `/admin` → `/admin/users`
- **Alternative considered:** tabs as nested routes. Rejected because routes unmount on navigation, which would lose unsaved Editing state when switching tabs.

### D2. One dockview for the whole workspace, panes filled by portals
- **The dockview:** a single `DockviewReact` (package `dockview`, v4) hosts:
  - the document panels (one per open document, `renderer: "always"` so they stay mounted);
  - three fixed pane panels: `pane:left`, `pane:right` and `pane:bottom`.
- **Default layout:** documents in the centre, left at 248px, right at 280px, bottom at 160px.
- **Filling the panes:** a document declares pane content with `<PaneSlot side="left" tabs={[...]}>…</PaneSlot>`. The slot portals its children into the pane panel's DOM node only while that document is active, so pane React state lives in the document's tree. For example, the builder's Fields and Properties stay wired to its reducer.
- **Empty panes:** a pane with no slot from the active document is hidden with the dockview group's visibility API, and its size is kept for when it comes back.
- **Pane header:** pane tab headers are our own `PaneHeader` (tabs, count badge, minimise, more). A pane with several tabs, such as bottom History | Schedules, switches inside the slot.
- **View tab:** the View ribbon tab toggles pane visibility and stores it per document kind.
- **Alternatives considered:**
  - A nested dockview per document: heavy, and panes would not be shared groups.
  - Plain CSS splits: no docking, which the user explicitly asked for.

### D3. Document registry
`shell/documents.tsx` maps each kind (`report`, `model`, `modelDraft`, `run`, `source`) to:
- its component;
- a title query and an icon;
- its URL builder;
- `canEdit(user)`.

Existing pages are split into document bodies:
- `ReportViewPage` → `ReportDocument` in Reading. The prompt bar stays, and the History and Schedules panes are added.
- `ReportBuilderPage` → `ReportDocument` in Editing. The toolbar becomes ribbon specs, and the Fields and Properties panels become `PaneSlot`s.
- `RunPage` → `RunDocument`, with `SqlPane` and `LogPane` slots.
- `ModelDetailPage` → `ModelDocument`.
- `ModelWizardPage` → `ModelDraftDocument`, used for both `new` and `edit`.
- `SourceDetailPage` → `SourceDocument`.
- `SchedulesPage` → `SchedulesPane` plus `ScheduleDialog`.

Reading and Editing of one report are a single document entry whose mode changes, so the tab keeps its place.

### D4. Ribbon as data
- **Declaring a ribbon:** documents call `useRibbon({ tabs, contextual })`. Tabs hold groups, and groups hold commands `{ id, label, icon, size, run, disabled?: string /* reason */, pressed?, href? }`.
- **Rendering:** the `Ribbon` renders the active document's spec. It adds:
  - the File button;
  - the Reading | Editing control, from the registry's `canEdit` and the current mode;
  - the active contextual tab, which is selected automatically when it appears.
- **Keyboard:** tabs are a WAI-ARIA tablist; commands are buttons with tooltips.
- **Quick access and search:** the title bar's Save, Undo and Redo and the command palette read the same command list (by id), so there is one source of truth.
- **Alternative considered:** JSX children per document. Rejected because the command palette and the quick access toolbar need the commands as data.

### D5. Unsaved changes guard
- **Registration:** documents register `{ dirty, save(): Promise<void>, discard() }` with the store.
- **One guard function:** `confirmLeave(docIds)` shows the Save / Don't save / Cancel dialog, one document at a time.
- **Who calls it:**
  - the mode switch;
  - closing a tab;
  - Sign out;
  - Reopen last session (it replaces the open documents).
- **Browser close:** `beforeunload` covers reload and closing the browser when any document is dirty.
- **Builder:** its `useBlocker` is removed. Route changes between tabs and File no longer unmount the builder, so they need no guard.

### D6. File view
- **Layout:** `FileLayout` is the title bar, the File menu (`FileMenu`, role-aware, with Back and Sign out) and a page. The workspace stays mounted and hidden (`display: none`), so documents keep their state.
- **List pages:** `ListPreview` is the shared list + preview layout: list, filters, keyboard row selection, Enter/double-click to open, and preview actions. The Reports, Models, Sources, Runs and Users pages are rebuilt on it from the existing queries.
- **Used by:** "Used by" for models is the reports list grouped by `model.id`.
- **Back:** Escape triggers Back.

### D7. Home, last session and needs attention
- **Recent:** recent documents come from the store's history (the last 10 opened, per user per device).
- **Needs attention:** models with status `needs_review`, plus sources that are `missing` or `error`. It reuses the list queries.
- **First run:** the existing health query drives the first-run panels.

### D8. Search
The command palette is built on the existing dialog primitive. It searches, on the client, the cached report, model and source lists (fetched on open), the active document's field tree, and the active ribbon commands. Results are grouped; Enter opens or runs the selected one. No new API.

### D9. Visual system
- **Tokens:** Tailwind theme tokens follow the prototype's palette:
  - warm neutrals;
  - ink `#1C1B18`;
  - duck accent `#F5C518` / `#E2B21A`;
  - dark title bar `#1F1E1B` and File menu `#2B2A26`;
  - square corners, 1px borders and 12px workspace text.
- **Dark theme:** dark equivalents are defined as CSS variables, and dockview's theme variables are mapped onto them, so the dark theme covers the panes.
- **Chart colours:** the series palette switches to the colour-blind-safe set from the prototype.

### D10. Testing
- **Unit tests:**
  - the store (open, activate, persist, last session);
  - route sync;
  - the guard;
  - ribbon rendering and keyboard;
  - `ListPreview`;
  - each document body, rendered through a `TestShell` that provides PaneSlots inline without dockview.

  happy-dom does not lay out, so dockview itself is not rendered in unit tests.
- **e2e:** the Playwright journeys in `e2e/tests` are rewritten for File, tabs, ribbon and panes. They exercise the real dockview.
- **Existing component tests:** tests that target page components (`reports.test.tsx`, `runs.test.tsx`, `models.test.tsx`, `sources.test.tsx`, `users.test.tsx`, `app.test.tsx`) move to the document and File page equivalents with the same assertions where behaviour is unchanged.

## Risks / Trade-offs

- [Portals into dockview panels can break focus order and keyboard navigation] → Pane content gets a skip link; dialogs use Radix focus trapping. e2e checks keyboard flow for the ribbon and the Fields pane.
- [Keeping every document mounted costs memory, and live queries keep polling] → Queries in inactive documents pause their refetch intervals (`enabled` / `refetchInterval` depend on being active), except running-run polling. Soft limit of 12 open tabs, after which the oldest clean tab is closed.
- [dockview layout JSON from an older version fails to load] → On error, fall back to the default layout and keep the open-document list.
- [Large rewrite of the web app breaks journeys] → Work in phases (shell → File pages → documents → polish). Keep existing component tests green at each phase. e2e must pass before archive.
- [happy-dom can't test dockview] → Shell behaviour is covered in Playwright. Logic lives in the store and the registry, which are unit-tested.

## Migration Plan

This is a frontend-only change. The old URLs redirect, and nothing in the database or API changes. The release ships in one go. To roll back, revert the web image. Saved workspace layouts in `localStorage` are versioned (`v: 1`); an unknown version is ignored.

## Open Questions

- Whether pane layouts should later sync per user on the server. This is deferred; it doesn't affect this change.
