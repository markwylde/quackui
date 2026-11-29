# Design

## Context

`BlockFrame` in `Canvas.tsx` draws the role buttons as the first in-flow child of the block's scrolling body, for both original charts (`data-drop-zone`) and template charts (`data-chart-role`). They appear when the block is selected or a field is being dragged, and the ECharts host resizes to the space left.

## Goals / Non-Goals

**Goals:** the plot and data table keep their size and position; the buttons keep working as click, keyboard and drop targets.

**Non-Goals:** changing which roles are shown, the Properties pane, or the crosstab's empty-role pads (they depend on the block's fields, not on selection).

## Decisions

- **Over the chart, not outside the block.** The issue allows either. Outside, the buttons would cover neighbouring blocks, leave the page when a block is at its top, and be hidden by blocks in front. During a drag every chart shows its buttons, so they would also take drops meant for the block above. Over the chart they stay within the block at every position, zoom and layer.
- **A layer beside the scrolling body.** A relative, isolated wrapper holds the body and an absolutely positioned layer at its top. The layer neither scrolls with the body nor adds to its scrollable height, so it can't cause a scrollbar. Isolation keeps the layer, like the rest of the block, below a block in front.
- **One row.** The buttons share one row, shrinking and shortening their labels (the full label is the tooltip) rather than wrapping, so a chart with many roles loses no more of its plot and every role stays a target in a narrow block (seven roles fit the 64px minimum width, as buttons have no side padding).
- **Only the buttons take the pointer.** The layer has `pointer-events: none` and the buttons (and the "Choose a role" row) turn it back on, with a solid background so labels read over the plot.
- **A chart without a plot leaves room for the row, selected or not.** Its messages (fields still needed, errors, no data) start below the buttons, so they stay readable without moving on selection.
- **The role chooser's message is below the row**, on one line, so it never pushes the buttons out of a short block.
- **The drop marker is drawn in the frame.** For both original and template charts, a marker for a role button is measured relative to the frame (divided by the zoom) and drawn above the layer, without a z-index so it stays in the block's own place in the order. Markers in the data stay in the body, which scrolls. The layer doesn't scroll, so a marker can't drift off its button.
- **The pointer handler moves to the wrapper**, so pressing a button still records whether the chart was selected and applies a value being typed. The layer comes first in the DOM, so the tab order is unchanged. A button's click selects its part, so the frame's double-click handler, which covers the body, is not needed for it.

## Risks / Trade-offs

- The buttons cover the top of the plot while the chart is selected → Reading is unaffected, the uncovered area still works, and a value or axis under a button has an equivalent in the buttons and in Properties.
