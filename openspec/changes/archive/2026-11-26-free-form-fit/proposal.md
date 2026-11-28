## Why

A free-form report is designed on a fixed 1120px page. Today's spec (Layout on narrow screens) has the viewer discard that design below 768px and stack the blocks in one column. This change replaces that behaviour on purpose. Users asked that free-form be "what you see is what you get", scaling or scrolling on narrow screens, with only grid reflowing.

## What Changes

- **Free-form reports** keep their layout at every width.
  - When the window is narrower than the page, the viewer scales the whole page down to fit, to no less than half size.
  - Below half size, the page scrolls sideways at half size.
  - It never scales up.
  - An **Actual size** toggle shows the page at 100% with sideways scrolling, for reading small text and drilling. **Fit** returns to the scaled view.
- **Grid reports** still reflow into one column, in reading order, below 768px.
- Runs show snapshots with the same layout.

## Capabilities

### Modified Capabilities

- `reports`: the "Layout on narrow screens" requirement changes.

## Impact

- `apps/web/src/components/report/canvas/ReportLayout.tsx`, used by the report viewer and the run page.
- Web tests. No API or data changes.
