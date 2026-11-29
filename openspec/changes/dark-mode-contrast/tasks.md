# Tasks

## 1. Charts

- [x] 1.1 Add dark surface values and dark Legacy colours to `chartPalette.ts`/`legacyOptions.ts`; verify unit tests assert 3:1 marks, 4.5:1 text, unchanged light values, and equality with the `.dark` CSS tokens
- [x] 1.2 Add the dark ECharts theme and use it in `EChartsPlot` by surface, light when printing; verify with a real-ECharts SVG test that a Legacy funnel's legend and labels are light and its borders are not white, that an unversioned column chart and pie are legible with unchanged layout, that heatmap cells have an outline, and that authored legend colour wins
- [x] 1.3 Use dark Legacy colours and gridlines in `Chart`, `TemplateChart` and `legacyOption`; verify with unit tests for both surfaces
- [x] 1.4 Make default inside-mark labels reach 4.5:1 in dark; verify by unit test over every palette colour
- [x] 1.6 Draw Legacy pie slices, which ECharts 6 leaves out for an undefined centre; verify by the real-engine test
- [x] 1.5 Update the dark values in `add-echarts-report-charts/design.md`; verify `openspec validate --all` passes

## 2. Chrome

- [x] 2.1 Raise the dark tokens and fix the component classes; verify a unit test reads `styles.css` and checks every text, icon and control token against its grounds
- [x] 2.2 Give context menu items a visible focus ring; verify by unit test on the class and by the e2e screenshot
- [x] 2.3 Update `DESIGN.md` dark values and contrast rule; verify they match `styles.css`

## 3. Integration

- [x] 3.1 Add e2e coverage that a Legacy chart drawn in dark has legible legend text and keeps legend and zoom state on theme switch, and that a printed chart from dark is light, with light and dark screenshots; verify `scripts/e2e.sh` passes for it
- [x] 3.2 Run axe colour-contrast in dark over sign-in, Home, each File page with a row selected, Account, a dialog, the search palette, a report in Reading and Editing with Properties, a context menu and the model editor, and fix findings; verify no violations remain
- [x] 3.3 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh`; verify all pass

## Workflow follow-up

- Archive the change after it merges.
