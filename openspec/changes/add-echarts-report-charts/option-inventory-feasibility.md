# ECharts 6.1.0 option inventory feasibility

The Docker probe read the 29,036,554-byte published inventory at website revision `de8a5ebbc0b981ff81eac54a2dc07f552ac2e119` and checked its SHA-256 against the versioned corrections file. It compared the inventory with the public `EChartsOption` declaration and exports installed from the exact 6.1.0 package. The release notes confirm changes checked in both inputs, including `xAxis.dataMin`, `xAxis.dataMax` and `xAxis.containShape`. [Published option schema](https://raw.githubusercontent.com/apache/echarts-website/de8a5ebbc0b981ff81eac54a2dc07f552ac2e119/en/documents/option.json) · [Apache ECharts release notes](https://echarts.apache.org/en/changelog.html)

| Measurement | Docker probe result |
| --- | ---: |
| Published root groups | 46 |
| Contextual inventory entries including objects and variant roots | 58,806 |
| Explicit variants across series, data zoom, visual map, graphic elements and dataset transforms | 43 |
| Series names agreed by schema, runtime exports and public declarations | 23 |
| Top-level component groups mapped to installers | 26 |
| Explicit variant groups or members left unassigned after aliases and the extension exception | 0 |
| Entries describing the arguments and return values of an executable callback | 1,205 |
| Missing public types resolved by the rich-text boolean descriptor rule | 562 |
| Published entries matched to fallback descriptors instead of direct public types | 17,795 |
| Fallback descriptors with supplemental container shape rules | 2,164 |
| Unresolved fallback descriptor shapes | 0 |
| First missing public types excluding descendants of already missing parents | 566 |
| Opaque or partially opaque public type paths with explicit descriptors | 9 |
| Type-only path candidates in schema contexts | 8,286 |
| Type-only candidates declared on shared ComponentOption or LabelOption | 1,593 |
| Prototype packed inventory | 653,282 bytes, 78,842 gzip bytes |
| Prototype packed inventory decode and index | 23.2 ms median, 29.1 ms p95 |
| Warm prototype path and shape validation of a 125,803-byte, 2,000-item fixture | 0.89 ms median, 1.55 ms p95 |

The timings summarize 100 runs in the Docker Bun environment. This probe validates representative paths and primitive shapes, including rejection of an unknown path. Production validation will also check ownership, resolved branches, security policy, semantic bounds and budgets.

## Reconciliation

- The probe walks singleton component and component-array alternatives, wildcard rich-style dictionaries and numbered tuple properties. For example, ECharts types the two positional members of `series[]<bar>.markLine.data` as a tuple, and the published snapshot expresses them as properties named `0` and `1`. It keeps the two slots distinct.
- The four data zoom and visual map variants map to their concrete component option interfaces because those interfaces inherit a broad discriminator. Ten graphic shapes share the graphic path declaration, so having a compiled `GraphicComponentZRPathOption` descriptor leaves their shape-specific properties to the published variant metadata and runtime source checks. The transform declaration accepts an arbitrary string type and opaque config. The explicit built-ins map to filter and sort. The release's transform installer registers those two, and the versioned correction records the external `xxx:xxx` extension exception. [Pinned transform installer](https://github.com/apache/echarts/blob/6.1.0/src/component/transform/install.ts)
- The callback arguments and return-shape paths under `series[]<custom>.renderItem` describe the JavaScript callback interface. The option itself needs an approved registered renderer reference under the change's policy. The probe counts these paths explicitly so the option generator can retain the public descriptions without treating the callback's internals as independent settings.
- The runtime label style reader supports `richInheritPlainLabel` on local text styles. The snapshot marks these paths boolean, while public declarations omit many local instances. The probe uses a boolean descriptor for that exact leaf at missing typed paths. Conversely, the declarations and runtime both support `colorLayer`, which the published root omits. The palette engine reads it in addition to `color`. [Pinned label style reader](https://github.com/apache/echarts/blob/6.1.0/src/label/labelStyle.ts) · [Pinned palette reader](https://github.com/apache/echarts/blob/6.1.0/src/model/mixin/palette.ts)
- `baseOption` is public and works at runtime. Published `options` and `media[].option` are underspecified containers. Versioned composition corrections record their recursive option type, which the eventual validator will need to restrict to the approved app branch scope. The `options.baseOption` probe report is a consequence of the declaration's recursion through an empty published container. It needs review under that branch scope before it becomes a control.
- Type inheritance creates candidates that require renderer evidence. For example, `title.mainType` is inherited as a dispatch field and `title.textStyle.position` comes from a shared label interface. A type-only candidate count gives the size of that review. The review must identify which inherited properties affect the particular renderer before exposing them.
- The versioned corrections describe opaque declarations such as `grid.tooltip`, map annotations, and local transform configurations. Missing public types fall back to the published declarative kinds and explicit, sourced container shape rules for omissions such as dash arrays, padding values and nested supplemental series. These feasibility descriptors inform production classification. They do not authorize resource URLs, callable branches or unrestricted overlays. Register LabelLayout for `series[]<bar>.emphasis.labelLine`. The probe verifies the ordinary and emphasized guide-line strokes with that installer.

## Runtime verification

The Docker tests use the modular 6.1.0 SVG renderer. They assert actual SVG output for nested bar emphasis fill and border, visual-map endpoint colors, and category removal after a zoom action. Responsive options switch titles after a width change and timeline options switch titles after a timeline action. During the probe an unregistered timeline installer produced a missing-component warning even for a media-only configuration. The larger application should register TimelineComponent for responsive charts. [Apache ECharts issue 21686](https://github.com/apache/echarts/issues/21686)

The engine's value-axis interval tick loop uses a per-loop fail-safe of 3,000 ticks, above the change's combined tick and split-line budget of 1,000. The runtime fixture renders over 1,000 split lines from a domain of 0–1,000 and an interval of 0.75. An application-level bound still needs the effective extent, interval, minor ticks and split-line counts. Similar work remains for generated calendar cells, graphic elements and repeating symbols. [Pinned interval implementation](https://github.com/apache/echarts/blob/6.1.0/src/scale/Interval.ts)

## Reproduce

```sh
scripts/bun.sh install --frozen-lockfile
mkdir -p .scratch/echarts-inventory
curl --fail --location 'https://raw.githubusercontent.com/apache/echarts-website/de8a5ebbc0b981ff81eac54a2dc07f552ac2e119/en/documents/option.json' --output .scratch/echarts-inventory/option.json
scripts/bun.sh scripts/inspect-echarts-options.ts .scratch/echarts-inventory/option.json .scratch/echarts-inventory/report.json packages/report/src/generated
scripts/bun.sh test apps/web/test/echarts-feasibility.test.ts
```

The detailed report contains the individual comparison paths for a repeatable review. The prototype inventory and timing include the candidate metadata. The production tests check that the packed index and the classified exceptions continue to match the reviewed pins.

## Production loading

The generated option index retains 58,806 published paths. The runtime index appends 127 source-backed and application-owned entries for composition, palette layers, visual map variants, coordinate IDs and stable series overrides. The visual map supplement fills the ten documented runtime channels inside each variant's `inRange` and `outOfRange` object. Vite loads the option resolver and index when a chart has authored options, or when the editor opens the advanced controls. Descriptions form independent imports, alongside the separate renderer and local geometry imports.

Docker Vite production output measured 1,237.47 kB for the app entry, 655.34 kB for the option index and 1,094.41 kB for the ECharts renderer. The content-specific help chunks were 203.53 kB and 911.36 kB. World geometry was 254.10 kB. An unauthenticated production shell in Docker Chromium requested only the app entry script. All five initial requests used the local origin. The reference-worker rendering and disposal figures remain part of the system integration suite.

A production-built fixture mounted the shared React Chart component with twenty column charts, each holding 100 categories and 12 series supplied in memory. Docker Chromium ran with 4 vCPU and 8 GiB limits and blocked external requests. Across 25 warmed edits, the changed ECharts item colour reached the first chart at 37.0 ms median and 41.3 ms p95. Three warm load runs took 1,331, 1,363 and 1,373 ms. All 60 retained chart hosts cleared their instance identifiers after unmount. Post-GC heap rose by 195,873 bytes across those runs. No external request was observed. The fixture isolates chart rendering with data already supplied.

Gauge split and minor-tick loops, effect-scatter ripple counts, and explicit pictorial symbol repeat counts also contribute to the runtime work check. The 6.1.0 pictorial renderer computes automatic repetition by dividing the bounding length by image spacing and offers no upper count in that loop. The shared work check accepts automatic repeats at save time and checks the positive symbol spacing, bounded axis geometry, and actual viewport before rendering. Docker Chromium verifies that exceeding the bound on resize shows a path-specific error and that restoring a supported viewport draws the chart again. [Pinned pictorial bar implementation](https://github.com/apache/echarts/blob/6.1.0/src/chart/bar/PictorialBarView.ts)

## Validation coverage

The reviewed index contains 58,933 descriptors, including 48,808 editable paths, 8,638 contextual managed paths, three approved references, and 1,484 unavailable entries. The coverage test checks the independent digest of published paths, the final descriptor digest, named controls, the fingerprint of unavailable paths and tested runtime work bounds. The generator packs upstream enum lists, scalar array element types, valid nullable types and primitive unions from the pinned public declarations with the contextual paths. New paths and descriptor changes require a review before updating these fingerprints.

The save and render validators share slot identity, range, ownership, shape and reference checks. Renderer coordinate IDs resolve to indices after branch composition, preserving references when earlier components disappear. Native dataset IDs keep lineage through local filter and sort. Managed Sankey links, graph categories and required template series are protected in all branches. Docker Chromium verifies responsive removal with the active timeline frame, rendered tooltip and toolbox text with hostile model labels, and a rejected inline GeoJSON property without a request or script execution.
