# Design

## Context

See proposal.md. Two paths build chart options: `legacyOption` (column, bar, line, pie) and `TemplateChart` (the rest). Named presets set only `textStyle`, axes and the visual map; ECharts does not apply global `textStyle` to legends or attached labels, so those stay light-only even there. Legacy sets no text or surface at all. ECharts also needs `darkMode` and a background colour to choose outside-label fills and halos.

## Goals / Non-Goals

**Goals:** one place for dark chart defaults; contrast checked by tests against the real tokens.

**Non-Goals:** restyling the light theme (some light tokens are also below AA, such as `fg-muted`; a separate change); new palettes; user-selectable themes.

## Decisions

1. **An ECharts theme, not more option plumbing.** `EChartsPlot` passes a dark theme object to `init` on a dark surface and none on a light one. A theme is the layer below options, so template, preset and authored settings win, and every component a template or author adds is covered. Rejected: ECharts' bundled dark theme (cool greys that clash with the warm neutrals, its own background); writing colours into every option (misses components that authors add).
2. **Theme switch recreates the chart**, as a renderer change already does; the existing snapshot (the legend's selection and the first zoom range, as a palette change or refresh keeps today) is restored. Authored charts with several independent zooms keep only what that snapshot keeps. Printing forces light.
3. **Surface values mirror CSS tokens.** Canvas cannot read CSS variables, so `chartPalette.ts` holds hex values for surface, text and rules, and a test requires them to equal the `.dark` tokens.
4. **Named dark surface becomes `#1f1d1a`** with text `fg-3` and boundary `fg-muted`. `add-echarts-report-charts` records `#111827`, `#CBD5E1`, `#94A3B8`; its design is updated. Series colours are the versioned part and are unchanged. Every categorical colour exceeds 3:1 on the new surface. Ramp ends do not (1.5 to 1.8:1); heatmap and map cells already carry a boundary outline, which does.
5. **Legacy on dark.** The eight colours below 4.5:1 on the surface (1.9 to 4.4:1) are replaced, in their slots and hue families; `#e69f00`, `#009e73`, `#56b4e9` and `#cc79a7` stay. Chosen by search and checked with a colour-vision validator: adjacent-slot ΔE is 8.9 in simulated colour-vision deficiency (light Legacy on dark: 8.4) and 17.6 in normal vision (13.0). 4.5:1 rather than 3:1 so that one dark ink reads on every mark (decision 6). Dark Legacy passes only colours: the named presets' `style` branch, which also changes legend, spacing and slots, is not used. `legacyOption` sets axis text, gridlines and pie borders as options, so those three are replaced there for dark.
6. **Inside labels.** ECharts hard-codes white inside treemap tiles, 1.6:1 on amber. Every dark series colour, named or Legacy, is light enough for one near-black ink, so the theme sets it, with a halo in the mark's own colour so decals don't cross the text. Other labels that can sit on a mark or on the surface (bars, pies, funnels, graph nodes, maps, heatmap cells, sunbursts, theme rivers) are light with an ink outline, which reads on both whatever position an author picks. Hollow points keep ECharts' white centre, which the engine fixes; the coloured rim carries the series.
7. **Tokens.** `fg-muted` and `stone-400` to `#9b958a`, `fg-faint` to `#7d776f`, `field` to `#7d776f` (3.8:1 on surface, 3.2:1 on hover). Two components with a border too light for a field, a grip icon, and the accent button's hover change class in dark only. Menu items that drop the outline on focus get an inset focus ring.

8. **Recorded runs follow the surface.** Appearance defaults already follow light or dark for Automatic; the theme is not part of the recorded configuration.
9. **Legacy pies.** `center: undefined` makes ECharts 6 draw no slices on either theme; found while checking legibility and fixed here by leaving the key out.
10. **Audit runner.** axe runs once from a scratch script in the Playwright Docker image, against the e2e stack, so no dependency is added. The unit test over the real tokens is the lasting guard.

## Risks / Trade-offs

- [Field borders are more prominent] → the least lightness that reaches 3:1 on the fill.
- [Dark Legacy charts change colour in eight slots, including the second and fourth] → specified; light and print do not change.
- [ECharts theme keys drift on upgrade] → a test against the real engine checks drawn colours, not only the theme object.

## Migration Plan

Front end only; revert the commit to roll back.
