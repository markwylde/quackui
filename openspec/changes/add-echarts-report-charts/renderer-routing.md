# Renderer routing proof

The Docker Playwright fixture renders ECharts 6.1.0 with the same registry on Canvas and SVG. It covers column, horizontal bar, line, pie, and a map made from a local GeoJSON polygon. It runs each shape at 100% and 65% scale in an offset free-form frame. Cartesian fixtures include a narrow legend, multiple value axes, and hidden axes and legend. Playwright clicks the rendered marks, drags actual browser fields, and uses Tab and Enter to select roles and pick a field in Properties.

| Input | Routing |
| --- | --- |
| Click a rendered mark | Use the supported ECharts series click event. The first click selects the block. A subsequent click on the selected chart identifies the mark. |
| Select or drop on Category, Legend, Values, or the map's Region key | Use named DOM controls and resolve the enclosing role at the event target. The controls wrap and are shown on selection or during a field drag. Keyboard selection in the role list and Add field use the same binding route. |
| Drop in the plot background of an original chart | Use the existing report drop rules for Category, then compatible Legend for a dimension, and Values for a measure. |
| Drop in the map background | Prompt for a named role. The prototype uses one region key and one value to exercise that route before the map binding contract exists. |

ECharts reported `North` for an actual mark click in every fixture. `containPixel` located the Cartesian grid even when the axes were hidden. Its grid containment result describes the plot as a whole. Use the named controls for individual axis, legend, and value roles across coordinate systems and renderer settings. The positioning code converts the known fixture mark from local chart coordinates to viewport pixels for Playwright. Browser DOM hit-testing handles the named controls at both scales.

The original charts sent List price to Category when dropped on the background and stored List price (Sum) when the same field was dropped on Values. The Cartesian fixtures also stored Brand (Count distinct) on Values, filled an available Legend from the background, refused a further background dimension when Category and Legend were full, and replaced Legend through its named target. They refused a split with multiple values and refused another value with a split configured. Pie refused a second value and a background dimension when only an unavailable split remained. Category refused a measure in all four original chart types.

All 20 Chromium cases passed with the Docker network disabled. After `scripts/bun.sh install --frozen-lockfile`, run this from the worktree.

```sh
docker run --rm --network none --ipc host \
  -u "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "$PWD":/w -w /w/e2e mcr.microsoft.com/playwright:v1.65.1-noble \
  npx playwright test --config chart-routing.config.ts
```

## Production renderer checks

The shared report result view now loads the chart engine for the original chart IDs in Editing, Reading, and retained runs. The isolated Docker app regression built and saved a legacy column chart using named field targets. It selected a painted Canvas mark inside the scaled editor and independently drilled into a category in Reading using keyboard-accessible chart data. The application, source and report suites passed all 18 Chromium cases in that run.

The production chart fixture also mounted a 12-series SVG chart. It checked 12 distinct rendered patterns, resized the chart host, verified that a reduced-motion preference disables authored animation, and used the keyboard to toggle a series and zoom. The fixture captured light and dark renders with Chromium's grayscale, deuteranopia and tritanopia simulations. Palette tests verify the 4.5:1 text and 3:1 mark and boundary contrast targets and preserve allocated slots when identities temporarily disappear.

The reference fixture ran in the Docker Chromium image with the network disabled, four CPUs, and 8 GiB of memory. With local data supplied and Chromium warmed, the three 20-chart loads took 2.59, 2.55, and 2.45 seconds. Ten style edits on a chart with 100 categories and 12 series had a median of 132 ms and a maximum of 134 ms, below the p95 budget. Explicit instance lookups after close found zero remaining charts. Heap growth after forced collection across the repeated load/close cycles was 1.46 MiB. A separate case verified that the renderer, option inventory and world geometry load on demand and independently.

To reproduce the reference run, add `--cpus=4 --memory=8g` to the Docker command above and pass `--workers 1 chart-performance.spec.ts` to the Playwright command.

The interaction fixture uses real Canvas and SVG sunbursts at 65% scale. Touching a hierarchy mark in Reading performs ECharts navigation. Editing disables that native action. Activating a data-row drill with Enter preserves the typed model value and row context. The two renderer settings preserve compatible reader legend and zoom selections when switched. Setting `xAxis[0].axisLabel.fontSize` through the resolved option path changed the actual SVG label size.

The authoring regression covers insert through the searchable picker, named drops, chart-role slot preservation when reordering through browser commands, exact undo after converting to Gauge, independently resetting the preset, and atomic Tree/JSON option edits. The option tests exercise path-policy messages, moving focus from the option path to its value, invalid draft rejection and resetting options. Neither appearance nor advanced option edits started a new data query. [Chart authoring guide](../../../apps/web/CHART_AUTHORING.md)

The composition fixture resolves a supplemental series through a local filter and sort of `$primary`. The production SVG click handler checks its effective dataset lineage and reads the source index from the rendered item's provenance dimension. Clicking the reordered point drilled to the original integer Year and its model row. An authored inline series appears in its own section in the accessible data view. An authored style on a typed category disappeared when its result row was filtered out and returned when the row came back. Safe tooltip tokens preserve exact text values and render model labels through text nodes.

The Legacy review checked the prior SVG palette, category order, axis direction, tick steps and compact value labels. Native ECharts layout determines the final geometry. Compact formatting is restored after JSON option resolution, including when a responsive branch supplies other axis label settings. An explicit formatter takes precedence. The Tree and JSON round-trip test retains sibling components and existing scalar settings when a path addresses a component by ID or index, including inside a media clause. A browser fixture forces the first ECharts option application to throw and verifies that a later appearance edit draws the chart again and restores typed mark drill.
