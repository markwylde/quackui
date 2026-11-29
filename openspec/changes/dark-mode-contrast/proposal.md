# Proposal

## Why

In the dark theme, charts draw ECharts' light defaults on a dark surface: near-black legends, white label halos and borders, and bright gridlines ([#92](https://github.com/markwylde/quackui/issues/92)). An audit of the dark palette also found chrome text and control borders below WCAG 2.2 AA.

## What Changes

- Charts of every preset and template, Legacy included, draw legends, labels, axes, gridlines, tooltips, zoom controls and mark borders in dark colours on a dark surface. Authored options still win.
- Charts in the named presets sit on the app's own dark surface instead of a blue-slate box. Their categorical, sequential and diverging colours do not change.
- Legacy keeps its colour order and hues. On a dark surface, its colours below 4.5:1 become lighter colours of the same hue family.
- Dark chrome tokens below AA are raised: placeholder, hint and empty-state text to 4.5:1; meaningful icons and control borders to 3:1.
- Light appearance, print, PDF and exports do not change.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `app-shell`: adds a contrast requirement for the dark theme.
- `reports`: adds chart legibility in the dark theme, and how Legacy adapts.

## Impact

- `apps/web`: `styles.css` dark tokens, chart palette, theme and plot, a few component classes, `DESIGN.md`, unit and e2e tests.
- `openspec/changes/add-echarts-report-charts/design.md`: the dark surface, text and boundary values it records.
- Builds on `add-echarts-report-charts`, which is implemented but not archived: its templates and presets are the ones meant here. Either archive order works, because these deltas only add requirements.
- No API, schema, migration or dependency changes.
