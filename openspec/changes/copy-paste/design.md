# Design

## Context

The builder (`apps/web/src/documents/ReportEditing.tsx`) has one selected block (optionally a part), a `duplicate` reducer action in `@quackui/report`, and Ctrl+S/Z/Y handled on `window` while the document is active. Images live per report in `report_images`; a definition naming an image its report lacks fails save with `unknown_image`. The editor always has a saved report id. Report calculations live in `definition.calculations` (ids derived from labels); model calculations (`mc:` ids) belong to the model and need no copying. Free-form layouts are in pixels, grid layouts in columns/rows (`layout.ts`, `convertLayout`).

## Goals / Non-Goals

**Goals:** copy/cut/paste one block within a report and across reports on the same model, in any browser tab, with its calculations and image; one undo step per paste or cut.

**Non-Goals:** multi-block selection; pasting a lone field or column; remapping fields onto another model; renaming clashing calculations; pasting tabs; turning external clipboard text or images into blocks.

## Decisions

1. **Envelope.** A copy is `{ kind: "quackui/block", version: 1, reportId, tabId, modelId, modelName, layoutMode, block, calculations }`, built and parsed by pure functions in `packages/report/src/clipboard.ts`. Parsing validates with the shared zod `BlockSchema`/`CalculationSchema`, so foreign or tampered data is rejected. Calculations are the block's report-calculation dependencies: ids from its fields (aggregation suffix `~agg` stripped), block filters and sort, closed transitively over calculation references; `mc:` ids are skipped.

2. **Clipboard = localStorage, driven by keydown.** Copy/cut/paste are handled on `keydown` (Ctrl/Cmd+C/X/V) alongside the existing undo keys, not on DOM `copy`/`paste` events, which WebKit fires only with a text selection or editable focus. The envelope is stored in `localStorage` under one key; a small store (`useSyncExternalStore` + the `storage` event) shares it across browser tabs and keeps Paste's enabled state live. The system clipboard is not written: block JSON there would pollute text paste elsewhere, and a keyboard paste reading it would need the async Clipboard API (secure context, permission prompt). Consequence: Ctrl+V on the canvas pastes the last copied block even if text was copied since — the same model as design tools' internal clipboards. Keys step aside when typing in inputs/contenteditable, or for Ctrl+C/X when the document has a non-collapsed text selection.

3. **Pure preparation, one commit.** `preparePaste(def, envelope, { tabId, modelId, newId })` returns `{ block, calculations }` or `{ problem }`: model mismatch, tab/report block limits, calculation id/label clash, calculation limit, combined chart settings limit, grid placement that doesn't fit. It applies the legacy `copied()` chart fix and layout conversion. A `paste` reducer action (`{ block, calculations }`) re-checks limits and clashes and returns `def` when refused. The web app commits the reduced definition after running `prune`/`dropUnsuitedFormatting` itself (as `editCalculation` does), so adding calculations can't trigger a second undo step. Cut stores the envelope then dispatches one `remove`.

4. **Placement.** Same report and tab as the source: offset like Duplicate (`duplicateLayout`). Otherwise: the block's own size (converted between layout modes via the same rule as `convertLayout`), placed below the tab's blocks.

5. **Images across reports.** Before committing a cross-report paste of an image block, the app fetches `GET /api/reports/:src/images/:id` and uploads to `POST /api/reports/:dst/images`, rewriting `imageId`; failure refuses the paste with the server's message. Undoing leaves an unused upload that the existing 24h purge removes.

6. **Where the commands live.** Copy and Cut: block context menu, ribbon Block group and the selected-block contextual tab (need a block). Paste: ribbon Edit group (next to Undo/Redo, needs only a copied block) and the block context menu. Icons: `ClipboardCopy`, `Scissors`, `ClipboardPaste`.

## Risks / Trade-offs

- [Cut, save, wait > 24h, then paste an image block into another report] → the source image may be purged; paste refuses with "Image not found". Acceptable and explained.
- [Ctrl+V pastes a stale block after copying text elsewhere] → only when focus is on the canvas, not in an input; documented in decision 2.
- [Two editors in split panes] → only the active document handles keys, as with Ctrl+Z.
- [Calculation clash refusal on same-label calcs] → message names the calculation so the editor can rename one; renaming on paste is a possible follow-up.
- [Edits land while a cross-report image uploads, and the re-check then refuses] → the uploaded image goes unused and the 24h purge removes it; it counts toward the target's image quota until then.
- [Page text selected earlier stays selected after a block is clicked] → Ctrl+C copies that text rather than the block; clicking elsewhere or Escape clears it. Accepted to keep native text copying intact.
