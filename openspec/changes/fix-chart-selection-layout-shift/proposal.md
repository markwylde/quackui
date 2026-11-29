# Proposal

## Why

Selecting a chart in Editing, or dragging a field, shows the chart's role buttons (Category, Value and so on) in the block's layout. The plot shrinks to make room, so the chart changes shape each time it is selected (issue #90).

## What Changes

- The role buttons are drawn over the top of the chart, inside its block, and take no space in it.
- Selecting a chart or dragging a field no longer changes the size or position of the plot or its data table.
- Between and around the buttons, the chart still takes clicks and drops.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `reports`: selection and field drags leave a chart's layout unchanged.

## Impact

`apps/web/src/components/report/canvas/Canvas.tsx` only, plus its unit and e2e tests. No data, API or schema change. Reading, runs and export don't show role buttons.
