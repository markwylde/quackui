# Proposal

## Why

QuackUI's four chart types cover basic comparisons and trends. Report authors also need distributions, relationships, hierarchies, geographic views, and control over how that data is presented and explored.

## What Changes

- Render charts with Apache ECharts in Editing, Reading, report previews, and historical runs. Preserve the four existing chart types, their data semantics, and their legacy appearance defaults.
- Provide model-backed templates for all 22 non-custom series in ECharts 6.1.0, common variants such as area and doughnut, and a registered range bar. The boxplot and candlestick templates use source fields at the intended chart grain, with role instructions that explain how to prepare them.
- Add a searchable ECharts option tree and equivalent JSON editing. Every applicable declarative option is editable directly or through a named control. Application-provided references cover approved callbacks and assets. A reviewed exception list records executable inputs, unsafe sinks, incompatible option branches, and documented engine limitations.
- Provide chart-wide and per-series appearance controls for colours, fills, borders, typography, axes, legends, labels, tooltips, and interactions. New charts authored in the current application default to a theme-aware palette and offer three curated schemes with light and dark variants.
- Keep chart data connected to the semantic model, including with supplemental inline data, and provide accessible data and keyboard drill. Preserve chart settings and styles in historical runs across compatible application upgrades.

## Capabilities

### New Capabilities

### Modified Capabilities

- `reports` gains the ECharts catalogue, chart-specific bindings and conversions, option coverage and validation, appearance presets, accessible interactions, and versioned compatibility.

## Impact

- `packages/shared` and `packages/report` gain the chart contract, validation, query binding, shaping, conversion, and drill support shared by the API and browser.
- `apps/web` gains the lazy ECharts renderer, chart picker, Properties editor, and accessible chart controls. Browser commands use the same chart definition and validation.
- Report and run storage stays JSON-based. Versionless clients can still save legacy-only reports. Version-aware writes protect chart settings once a report uses them. Opening history displays recorded chart data. Run again uses the current saved report and the previous prompt answers. Existing model query and scheduling paths remain in use.
- Implementation starts by validating the option inventory, builder hit targets, and semantic query and drill fixtures. A vertical slice covering an ordinary chart, a specialised chart and a map precedes catalogue expansion.
