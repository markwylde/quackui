# Proposal

## Why

Issue #91 asks for copy and paste of objects in a report. Today the builder can only duplicate a block in place or copy it to another tab of the same report, so reusing a table, chart or text block in another report means rebuilding it field by field.

## What Changes

- The report builder gets **Copy**, **Cut** and **Paste** for the selected block: Ctrl/Cmd+C, Ctrl/Cmd+X and Ctrl/Cmd+V on the canvas, plus the block's right-click menu and the ribbon's Block group.
- A copied block can be pasted into the same report (any tab) or into another report open in the same browser, as long as the target report uses the same model. Text and image blocks paste into any report. Blocks adapt between free-form and grid layouts.
- Report calculations the copied block uses travel with it and are added to the target report; a paste that would clash with a different calculation of the same id is refused.
- An image block pasted into another report brings its image with it (uploaded to the target report).
- Paste lands on the active tab, offset from the original when pasted into the same tab, respects the tab and report block limits, and is one undo step. Cut is a copy plus a removal, and is also one undoable step.
- The copied block is kept in the browser (shared across browser tabs), not on the system clipboard; text copying in inputs and selected text keep working as before.

## Capabilities

### New Capabilities

### Modified Capabilities
- `reports`: adds copy, cut and paste of blocks; modifies Builder editing keys (Ctrl/Cmd+C/X/V) and Block count limits (paste is refused at the limits).

## Impact

- `packages/report`: pure clipboard envelope (build, parse, validate) and a `paste` reducer action, with unit tests.
- `apps/web`: a browser-wide block clipboard store, keyboard handling, block context menu, ribbon Block/contextual commands, image re-upload on cross-report paste, component tests; e2e coverage with screenshots.
- No API, schema or migration changes: image copy uses the existing image GET and upload routes.
