## ADDED Requirements

### Requirement: Chart legibility in the dark theme
On a dark surface, every chart SHALL draw the text it adds outside its marks, including legends, labels, axes, scales and tooltips, at 4.5:1 or more, and its axis lines and categorical marks at 3:1 or more. Gridlines and mark separators SHALL recede into the surface. This SHALL hold for every template and preset, including Legacy. Explicit author settings SHALL take precedence.

#### Scenario: Low end of a colour ramp
- **WHEN** a heatmap or map cell in a named preset takes a ramp colour below 3:1 on the dark surface
- **THEN** the cell has an outline of at least 3:1 against the surface and a labelled scale is shown

#### Scenario: Legacy funnel
- **WHEN** a reader views a Legacy funnel chart with a legend in the dark theme
- **THEN** its labels and legend are light on the dark surface, without a white halo, and its slices have no white border

#### Scenario: Switch theme with a chart open
- **WHEN** a reader switches between light and dark with a chart open, a legend entry turned off and the chart zoomed
- **THEN** the chart redraws in the new appearance, that entry stays off and the zoom range stays

#### Scenario: Authored colour
- **WHEN** an author has set a chart's legend text colour
- **THEN** that colour is used on light and dark surfaces

#### Scenario: Past run
- **WHEN** a reader in the dark theme opens a run recorded before this requirement
- **THEN** its charts use the dark appearance, and its data, layout and authored settings are unchanged

#### Scenario: Print from dark
- **WHEN** a reader in the dark theme prints a report or downloads its PDF
- **THEN** its charts are drawn in their light appearance

### Requirement: Chart surface matches the app
On a dark surface, a chart in a named preset SHALL be drawn on the same ground as the block that holds it. Named presets SHALL keep their categorical, sequential and diverging colours.

#### Scenario: Harbour chart in dark
- **WHEN** a reader views a Harbour chart in the dark theme
- **THEN** its ground matches the block around it and its series keep their Harbour dark colours

### Requirement: Labels inside chart marks
On a dark surface, labels a chart draws inside its marks by default SHALL have at least 4.5:1 contrast against a mark of any shipped colour, or against an outline drawn around the label, in every preset. Labels that run past their mark SHALL stay legible on the surface.

#### Scenario: Treemap labels
- **WHEN** a reader views a treemap in the dark theme with a shipped preset
- **THEN** each tile's label has at least 4.5:1 contrast against that tile

#### Scenario: Narrow sunburst slice
- **WHEN** a sunburst label is longer than its slice and runs onto the dark surface
- **THEN** the label is legible on the slice and on the surface

### Requirement: Legacy colours on a dark surface
Legacy SHALL keep its colour order on every surface. On a dark surface each Legacy colour below 4.5:1 SHALL be replaced by a lighter colour of the same hue family that reaches 4.5:1; the others SHALL not change. On a light surface and on paper Legacy SHALL not change.

#### Scenario: Layout unchanged
- **WHEN** a reader switches a Legacy chart between light and dark
- **THEN** its legend position, spacing, colour assignment and patterns are the same in both

#### Scenario: Eighth series
- **WHEN** a reader views a Legacy chart with twelve series in the dark theme
- **THEN** the eighth series is a mid blue, distinguishable from the second and fifth, and it is dark blue in the light theme
