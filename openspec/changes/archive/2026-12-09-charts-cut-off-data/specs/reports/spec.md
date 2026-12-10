# Spec Delta

## MODIFIED Requirements

### Requirement: Chart display limits
Category matrices and slices SHALL show at most 100 categories and 12 series plus one "Other" category and one "Other" series, which combine the rest so that the chart accounts for all of its data. Other templates SHALL use at most 2,000 input records and 2,000 generated items and preserve whole groups in input order. Charts SHALL provide an accessible text equivalent. Multiple series SHALL have a legend by default and remain identifiable in the data view when it is hidden.

#### Scenario: Too many categories
- **WHEN** a column chart without Max rows is drawn over 150 products
- **THEN** it draws the first 100 products and an "Other" column combining the other 50, and says that "Other" combines 50 categories

#### Scenario: Too many series
- **WHEN** a stacked column chart's split has 20 channels
- **THEN** it draws the first 12 channels and an "Other" series combining the other 8, and every stack adds up to its category's total

#### Scenario: Suppress a visible legend
- **WHEN** an editor hides the legend on a chart with multiple series
- **THEN** its accessible text equivalent still names each series

#### Scenario: Graph cap includes derived nodes
- **WHEN** drawing another edge and its new endpoints would exceed the generated item limit
- **THEN** the edge and endpoints are omitted as a group and the chart reports the omission

### Requirement: Category chart bindings
Column, horizontal bar, line, area, stacked and pictorial bar presets SHALL take one category dimension and one or more numeric measures. An optional split limits the chart to one measure and disables Max categories. Mixed bar/line SHALL take a category and at least two numeric measures without a split. Pie, doughnut and funnel SHALL take a category and one numeric measure without a split and omit negative values with a note.

#### Scenario: Split stacked chart
- **WHEN** an editor binds Category, one numeric measure, and Channel as a split on a stacked column chart
- **THEN** the chart shows stacks by Channel, Properties shows Max categories as unavailable, and adding a second measure reports that a split chart shows one measure

#### Scenario: Negative doughnut slice
- **WHEN** a doughnut result contains a negative value
- **THEN** the chart omits that slice and reports why

#### Scenario: Negative values in Other
- **WHEN** a pie chart's "Other" slice combines categories whose total is negative
- **THEN** the chart omits the "Other" slice and reports why, like any other negative slice

### Requirement: Point and multidimensional chart bindings
Scatter and effect scatter SHALL accept numeric dimensions or measures for X and Y, optional independent identity and split dimensions, and optional numeric size. Bubble SHALL require size. Cartesian heatmap takes two coordinate dimensions and a numeric measure. Calendar heatmap takes date and a numeric measure. Radar and parallel take at least three and two numeric measures respectively, with optional entity. None of these charts SHALL offer Max rows.

#### Scenario: Coincident points
- **WHEN** a scatter chart uses raw X and Y dimensions with equal coordinates for multiple customers
- **THEN** the builder explains that those coordinates group together without an identity, and binding Customer as identity keeps those points separate while a Region split colours them independently

#### Scenario: Empty heatmap cell
- **WHEN** a heatmap receives a row with a null measure
- **THEN** the corresponding cell is empty and the data view identifies the missing value

### Requirement: Charts that require complete data
Boxplot, candlestick and theme river SHALL disable Max rows. When a chart budget prevents using the complete result, these charts SHALL replace the plot with available rows and a completeness notice. Theme river's generated item count includes its date-by-stream grid. Historical rendering SHALL apply the same decision to the recorded data. When the server's row cap cuts their result, they SHALL follow "Charts never draw a cut-off result".

#### Scenario: Truncation may hide observations
- **WHEN** a candlestick result is cut by the server's row cap
- **THEN** the chart is not drawn and says there is too much data to draw it

#### Scenario: Truncation may hide stream values
- **WHEN** a run's theme river result was cut by the server's row cap
- **THEN** the run says there is too much data to draw the chart instead of drawing it, and never treats a gap as zero

#### Scenario: Budget may hide stream values
- **WHEN** a theme river's date-by-stream grid exceeds its generated item budget
- **THEN** the chart shows the available rows and a completeness notice without treating gaps as zero

### Requirement: Row options in Properties
The Properties pane SHALL offer Max rows and Rows per page, in that order and with the same controls, for a selected table and for a selected crosstab. Clearing Max rows SHALL show all rows up to the server's row cap. A category chart SHALL offer Max categories only, from 1 to 100; other charts SHALL offer neither.

#### Scenario: The same options on both
- **WHEN** an editor selects a table and then a crosstab
- **THEN** each shows a Max rows field and a Rows per page choice of Off or a page size

#### Scenario: Changing the page size
- **WHEN** an editor sets a crosstab's Rows per page to 100 and saves
- **THEN** the crosstab pages at 100 rows in Editing and in Reading, and the change is one undo step

#### Scenario: Chart options
- **WHEN** an editor selects a column chart and then a scatter chart
- **THEN** the column chart shows Max categories and the scatter chart shows no row option

### Requirement: Turn into keeps fields
Turning a block into another type SHALL keep every field the new type can hold. The builder SHALL match roles first, then fill compatible slots in display order. Original charts place dimensions in category then series and measures in values. Omitted field sorts are dropped. Max rows carries over where supported, capped at 100 for a category chart's Max categories, and Rows per page between tables and crosstabs. The builder SHALL identify fields, filters, limits and explicit options it leaves out.

#### Scenario: Chart to pie loses a measure
- **WHEN** an editor turns a column chart with Quantity and Net amount into a pie
- **THEN** the pie shows Quantity, and the builder says Net amount was left out

#### Scenario: Table to crosstab keeps its row options
- **WHEN** an editor turns a table with Max rows 20 and Rows per page 10 into a crosstab
- **THEN** the crosstab has Max rows 20 and Rows per page 10, and nothing is reported as left out

#### Scenario: Undo an incompatible chart option discard
- **WHEN** an editor turns a chart with an explicit Cartesian axis option into a gauge and undoes the conversion
- **THEN** the previous chart, fields and axis option are restored

#### Scenario: Table to column chart with a large limit
- **WHEN** an editor turns a table with Max rows 250 into a column chart
- **THEN** the chart has Max categories 100

#### Scenario: Table to scatter drops the limit
- **WHEN** an editor turns a table with Max rows 50 into a scatter chart
- **THEN** the scatter chart has no Max rows and the builder says the limit was left out

## ADDED Requirements

### Requirement: Max categories
A category chart's (column, bar, line, area, stacked, pictorial bar, mixed, pie, doughnut, funnel, range bar) Max rows SHALL limit the categories drawn, not its query's rows. The first N categories in the chart's sort order SHALL be drawn and every other category combined into one "Other" category aggregated from the underlying data. Without Max rows the limit SHALL be 100; above 100 it SHALL be treated as 100. Properties SHALL label it Max categories.

#### Scenario: Top 15 cities
- **WHEN** a bar chart of companies by city, sorted by count descending with Max rows 15, is drawn over several thousand cities
- **THEN** it draws the 15 largest cities and an "Other" bar whose count is the number of all other companies, the bars add up to the total, and no "Data incomplete" warning is shown

#### Scenario: Within the limit
- **WHEN** a pie chart with Max rows 12 has 8 legal forms
- **THEN** it draws 8 slices and no "Other" slice

#### Scenario: Saved limit above 100
- **WHEN** a column chart saved with Max rows 250 is drawn over 300 products
- **THEN** it draws 100 products and an "Other" column combining the other 200

#### Scenario: Sectioned chart
- **WHEN** a bar chart with Max categories 5 sits on a tab sectioned by region
- **THEN** each region's chart draws that region's top 5 categories and its own "Other" bar with its own count

#### Scenario: Range bar
- **WHEN** a range bar chart with Max categories 10 has 30 categories
- **THEN** it draws 10 ranges and an "Other" range whose low and high are aggregated over the other 20 categories

### Requirement: Max rows only on category charts
Only category charts SHALL offer Max rows. Scatter, effect scatter, bubble, heatmap, calendar heatmap, radar, parallel, tree, treemap, sunburst, graph, Sankey, chord, map and geographic lines SHALL NOT offer it, and a Max rows saved on them SHALL be ignored when their query runs.

#### Scenario: Saved scatter limit
- **WHEN** a report saved with a scatter chart whose Max rows is 500 is opened
- **THEN** the chart's query asks for all points, and Properties does not show Max rows

#### Scenario: Saving a chart with an ignored limit
- **WHEN** an editor saves a report whose heatmap still carries a Max rows from an earlier version
- **THEN** the save succeeds and the heatmap draws all of its data

### Requirement: Charts never draw a cut-off result
A chart SHALL NOT draw a result that the server's row cap cut. Instead of the plot it SHALL say there is too much data to draw the chart and ask for filters. The "Data incomplete" warning SHALL NOT appear on a chart. In a sectioned tab, this SHALL apply to each section whose rows the cap may have cut.

#### Scenario: Scatter over the row cap
- **WHEN** a scatter chart's query returns more points than the server's row cap
- **THEN** no points are drawn and the block says there is too much data to draw this chart, add filters to narrow it

#### Scenario: Run history
- **WHEN** a stored run's chart result was cut by the row cap
- **THEN** the run shows the same message instead of a partial chart

#### Scenario: Run from before folding
- **WHEN** a run stored before this change holds a top 15 bar chart whose result stopped at its own Max rows
- **THEN** the run still draws those 15 bars

### Requirement: Other marks
An "Other" category or series SHALL be labelled "Other" and drawn after the named ones. An "Other" series, and an "Other" category of a chart with one series, SHALL be drawn in a neutral colour. Either SHALL be named in tooltips, the text equivalent and the data view with the number of values it combines. Shared and embedded views SHALL draw "Other" the same way.

#### Scenario: Share link
- **WHEN** a folded chart is viewed through a share link
- **THEN** it draws the "Other" bar labelled "Other", not "(empty)"

#### Scenario: Other next to an empty category
- **WHEN** a chart has an "(empty)" category among its first categories and an "Other" category
- **THEN** both are drawn as separate marks with their own values

### Requirement: Other marks are not interactive
A mark whose category or series is "Other" SHALL NOT drill down, drill through, or filter other blocks, by click, keyboard or data view.

#### Scenario: Click Other
- **WHEN** a reader clicks the "Other" bar of a chart with drill-through
- **THEN** nothing opens and no filter is applied

#### Scenario: Named category in the Other series
- **WHEN** a reader clicks the "Other" segment of the Books stack in a stacked column chart split by channel
- **THEN** it does not filter or drill by Books
