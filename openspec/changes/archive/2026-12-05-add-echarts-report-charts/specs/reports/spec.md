# Spec Delta

## ADDED Requirements

### Requirement: ECharts chart catalogue
The picker SHALL expose all 22 non-custom series in ECharts 6.1.0 with model bindings. It SHALL include the original types and presets for stacked bar and column, area, stacked area, doughnut, bubble, calendar heatmap, mixed bar/line and a registered range bar. Each preset SHALL list required and optional roles, cardinality, accepted values, plot limits, and applicable interactions.

#### Scenario: Create a specialised chart
- **WHEN** an editor selects Candlestick and binds the observation key, Date, Open, Close, Low, and High from prepared source rows
- **THEN** the chart draws the candles in date order and identifies the source fields in the data view

#### Scenario: Use a registered Custom series
- **WHEN** an editor selects Range bar and binds Category, Low, and High
- **THEN** the chart draws the interval between Low and High with its application-provided Custom renderer

#### Scenario: Combine chart series
- **WHEN** an editor selects the mixed bar/line preset and binds Revenue and Margin to separate series
- **THEN** both measures use the same category axis, and the editor can place Margin on a secondary value axis

### Requirement: Chart-specific field bindings
Bindings SHALL retain model field and aggregation identities through save, reload, duplication, and undo. Model-backed charts SHALL use report and block filters, prompts, and applicable drill, sort and Max rows controls. The editor SHALL refuse incompatible roles with a reason. Sorting SHALL be deterministic for equal ordered values.

#### Scenario: Gauge without a category
- **WHEN** an editor places a numeric revenue measure in a gauge's Value role and answers a Year prompt
- **THEN** the gauge renders the model's resulting revenue for that year with no category binding required

#### Scenario: Regional mapping
- **WHEN** an editor chooses an available map and binds a Region key and a numeric Sales measure
- **THEN** matching regions are coloured by Sales, and unmatched keys are reported without being assigned to other regions

### Requirement: Category chart bindings
Column, horizontal bar, line, area, stacked and pictorial bar presets SHALL take one category dimension and one or more numeric measures. An optional split limits the chart to one measure and disables Max rows. Mixed bar/line SHALL take a category and at least two numeric measures without a split. Pie, doughnut and funnel SHALL take a category and one numeric measure without a split and omit negative values with a note.

#### Scenario: Split stacked chart
- **WHEN** an editor binds Category, one numeric measure, and Channel as a split on a stacked column chart
- **THEN** the chart shows stacks by Channel, Properties shows Max rows as unavailable, and adding a second measure reports that a split chart shows one measure

#### Scenario: Negative doughnut slice
- **WHEN** a doughnut result contains a negative value
- **THEN** the chart omits that slice and reports why

### Requirement: Point and multidimensional chart bindings
Scatter and effect scatter SHALL accept numeric dimensions or measures for X and Y, optional independent identity and split dimensions, and optional numeric size. Bubble SHALL require size. A split disables Max rows. Cartesian heatmap takes two coordinate dimensions and a numeric measure. Calendar heatmap takes date and a numeric measure. Radar and parallel take at least three and two numeric measures respectively, with optional entity.

#### Scenario: Coincident points
- **WHEN** a scatter chart uses raw X and Y dimensions with equal coordinates for multiple customers
- **THEN** the builder explains that those coordinates group together without an identity, and binding Customer as identity keeps those points separate while a Region split colours them independently

#### Scenario: Empty heatmap cell
- **WHEN** a heatmap receives a row with a null measure
- **THEN** the corresponding cell is empty and the data view identifies the missing value

### Requirement: Statistical chart source grain
Boxplot and candlestick SHALL use one prepared source row per category or time value, identified by a unique observation key. Boxplot binds numeric dimensions for min, Q1, median, Q3 and max. Candlestick binds numeric dimensions for open, close, low and high. Charts SHALL diagnose missing values, inconsistent ranges and multiple returned rows for the same category or time. Range bar SHALL take a category and two numeric measures and diagnose missing or reversed bounds.

#### Scenario: Detect duplicate candles
- **WHEN** two returned rows supply candles for the same date, even if they share an observation key
- **THEN** the chart identifies the ambiguous date and omits its candle

#### Scenario: Prepare boxplot data
- **WHEN** an editor tries to use raw transaction amounts for a boxplot
- **THEN** the role instructions explain that the five summary values must be available as numeric dimensions at the intended grouping grain

### Requirement: Hierarchy and relationship chart bindings
Tree, treemap, and sunburst SHALL take ordered dimension levels and an additive, non-negative numeric leaf weight. Incomplete paths and invalid weights SHALL be reported and omitted. Branch sums are layout weights. Graph, Sankey and chord SHALL bind source and target dimensions and a finite non-negative weight, optional for graph. Invalid edges SHALL be reported. A Sankey that cannot lay out a cycle SHALL offer its edge data.

#### Scenario: A relationship chart uses model values
- **WHEN** an editor binds Origin and Destination dimensions and a Shipment count measure to a Sankey chart
- **THEN** the chart draws the links from those dimension pairs with the measure as weight

#### Scenario: Refuse a non-additive hierarchy weight
- **WHEN** an editor tries to use Distinct customers as a treemap's leaf weight
- **THEN** the builder rejects the binding and explains that branch sizes require sums or counts additive across disjoint leaves

### Requirement: Time, geographic and scalar chart bindings
Theme river SHALL bind date and stream dimensions and one non-negative numeric measure. In a complete result, missing pairs contribute zero to geometry and appear as missing in the data view. Map SHALL take an asset, a region dimension and a numeric measure. Geographic lines SHALL take an asset and numeric longitude and latitude dimensions for each endpoint, with optional weight. Gauge SHALL take one numeric measure at report filter grain, with no Max rows.

#### Scenario: Compare time values without date shifts
- **WHEN** a calendar or time-oriented chart displays a model date in a browser west of UTC
- **THEN** the mark and displayed date stay on the model's original calendar day

### Requirement: Charts that require complete data
Boxplot, candlestick and theme river SHALL disable Max rows. When server truncation or a chart budget prevents using the complete result, these charts SHALL replace the plot with available rows and a completeness notice. Theme river's generated item count includes its date-by-stream grid. Historical rendering SHALL apply the same decision to the recorded data and truncation flag.

#### Scenario: Truncation may hide observations
- **WHEN** a candlestick result is truncated after a row that could have another observation for the same timestamp
- **THEN** the chart shows the available data and explains that completeness cannot be established

#### Scenario: Truncation may hide stream values
- **WHEN** a run's theme river result is truncated with an apparent gap in a stream
- **THEN** the run shows a completeness notice and available rows without treating the gap as zero

### Requirement: ECharts option coverage
The searchable tree and equivalent JSON editor SHALL cover the pinned upstream option inventory by path and variant. Each applicable option SHALL be directly editable, managed through a named control, or configurable through an approved reference. Exceptions SHALL be documented by path and confined to executable inputs, unsafe sinks, remote resources, excluded extensions or reproduced engine limitations. Unknown paths SHALL produce a diagnostic.

#### Scenario: Edit a deeply nested option
- **WHEN** an editor sets a continuous visual map's colours and a series' emphasis border width in JSON and applies the change
- **THEN** both settings appear in the option tree and survive reopening the saved report

#### Scenario: Configure chart interactions
- **WHEN** an editor adds inside zoom, a mark line, and a supported tooltip template to a compatible chart
- **THEN** Reading renders the reference line and formatted tooltip and lets the reader zoom the axis

#### Scenario: Inspect a managed path
- **WHEN** an editor searches for the source of the primary model data
- **THEN** the option tree identifies the model binding that supplies it and directs the editor to the binding controls

### Requirement: Advanced chart composition
Editors SHALL configure multiple compatible series, axes, coordinate systems and datasets through explicit references. Each effective timeline or responsive configuration SHALL default to at least one visible model-backed series, including typed adapter series and supported local transforms. Supplemental inline data SHALL be labelled in the data view. The editor SHALL reject replacement of model values through an option override.

#### Scenario: Inline comparison series
- **WHEN** an editor adds an inline target series alongside model-backed actuals
- **THEN** the data view identifies the target as inline, and a new prompt answer refreshes actuals while the target values stay fixed

#### Scenario: Protect a specialised model series
- **WHEN** an editor sets a media branch that replaces a model-backed Sankey's generated links with inline links
- **THEN** applying it fails at the protected path and the chart keeps its previous model-backed links

### Requirement: Stable option overrides
Series, component and model item overrides SHALL be keyed by stable identity. Inheritable component overrides SHALL reset to the inherited values when cleared. Non-component arrays SHALL replace the inherited array. Valid falsy values SHALL round-trip. A series or item that temporarily disappears after a filter change SHALL recover its saved overrides when it returns.

#### Scenario: Keep a filtered series style
- **WHEN** a Year prompt temporarily removes a series whose border was customised
- **THEN** its override remains stored, its colour slot is reserved in the open chart, and its colour and border return when the same series reappears

### Requirement: Chart option validation
Applying options SHALL be atomic in the builder, browser commands and report saves. The system SHALL report unknown, invalid, unavailable and conflicting options with their paths and reasons. Chart settings and model values SHALL be rendered as data. Only approved application references can select executable behavior or local assets. Validation applies to all option branches and embedded resources.

#### Scenario: Reject an invalid options draft
- **WHEN** an editor applies a draft with an invalid nested option
- **THEN** the editor reports its path and reason, and the current preview, saved settings, and history keep the last valid configuration

#### Scenario: Render model labels safely
- **WHEN** a model category contains markup, script-like text, or a remote resource reference
- **THEN** chart labels, tooltips, the data view, and toolbox views display it as data without executing script or fetching resources

#### Scenario: Reject a disallowed chart option
- **WHEN** a report save or browser edit submits a script callback or remote image source in a deeply nested option branch
- **THEN** it returns a validation error at the affected path and keeps the previous accepted definition

### Requirement: Chart configuration resource limits
Chart options and inline data SHALL be limited to 128 KiB per chart, with one separate inline map asset up to 128 KiB, 500 features and 8,000 vertices. A report SHALL allow at most 1 MiB of chart settings and assets. Limits SHALL apply to all branches and before save and render. Over-budget settings SHALL fail with a path and the exceeded limit.

#### Scenario: Oversize geometry
- **WHEN** an editor imports a single feature with more than 8,000 vertices
- **THEN** the import is rejected at the asset path with the vertex limit and the current chart remains usable

### Requirement: Chart rendering work limits
Settings that can multiply rendering work SHALL have a documented work limit or a reviewed renderer bound. Before rendering, the system SHALL check effective option and data combinations against the limits for generated ticks, calendar cells, annotations and graphics. It SHALL reject over-budget edits and show a path, limit and data fallback when a later result exceeds a computational limit.

#### Scenario: Small axis interval
- **WHEN** an editor sets a valid positive interval that would generate more than the chart's tick budget
- **THEN** the builder rejects it with the option path and limit, without attempting to draw those ticks

#### Scenario: Larger result crosses the budget
- **WHEN** a prompt changes the domain and a saved axis interval would now exceed the tick budget
- **THEN** the block shows a path and limit message and its data view, while the rest of the report remains usable

### Requirement: Chart appearance presets and controls
The editor SHALL provide three curated presets with light and dark variants for categorical, sequential and diverging colours. Applicable chart and series controls SHALL include colours, backgrounds, borders, opacity, line styles, text, axes, legends, labels, tooltips and gridlines. Settings SHALL support preview and reset to inheritance. Shipped text SHALL reach 4.5:1 contrast and essential visual boundaries SHALL reach 3:1.

#### Scenario: Choose a palette and change one series
- **WHEN** an editor changes the palette and then sets a series' fill and border
- **THEN** the series uses the explicit settings, the others inherit the palette, and resetting the series restores its palette styling

#### Scenario: Edit a chart part
- **WHEN** an editor selects a chart series
- **THEN** Properties offers appearance controls for the series alongside its applicable sort and aggregation controls

#### Scenario: Automatic palette in dark mode
- **WHEN** a reader switches to dark appearance with a chart using Automatic
- **THEN** the chart adapts its inherited colours, text and gridlines and retains explicit overrides

### Requirement: Default palette series identification
The shipped modern presets SHALL identify simultaneous series by a non-colour cue or direct label, including within the first 12 slots. Legend keys SHALL match their marks and gradient charts SHALL provide a labelled scale and accessible values. Explicit custom styling and Legacy SHALL retain the data view and preserve the author's effective styling.

#### Scenario: Identify a series in monochrome
- **WHEN** a reader views a chart with 12 simultaneous series in a shipped modern preset in grayscale
- **THEN** each series can be matched to its labelled legend entry by a unique non-colour cue or read directly from its label
- **AND** the data view identifies every series

### Requirement: Chart defaults and configuration persistence
For version-aware writers, fresh charts SHALL default to Automatic. Unversioned charts keep Legacy. Chart conversion, duplication and restoration through undo SHALL retain the effective preset, including Legacy. Saving SHALL retain bindings, authored options and configuration version. Each accepted options apply, reset, or preset change SHALL be one undoable edit.

#### Scenario: Create through a current client
- **WHEN** a version-aware client adds a fresh column chart alongside an older unversioned column chart
- **THEN** the new chart saves with Automatic and the existing chart retains Legacy

#### Scenario: Duplicate and restore a legacy chart
- **WHEN** an editor duplicates a legacy chart or deletes it, saves, undoes the deletion and saves again
- **THEN** the duplicate or restored chart keeps its legacy appearance and selected settings

#### Scenario: Convert a legacy chart
- **WHEN** an editor converts a legacy column chart to an area chart and then resets its preset
- **THEN** conversion preserves Legacy, and the reset selects Automatic

### Requirement: Chart configuration write compatibility
A write that submits or overwrites versioned chart settings SHALL require a supported chart write version. A missing or unsupported version SHALL cause a conflict before the report body or revision changes. Versionless writers SHALL still be able to save reports containing only unversioned chart shapes. The existing revision check SHALL also apply.

#### Scenario: Repeated saves from a versionless client
- **WHEN** a versionless client creates a report with traditional charts or adds one to a legacy-only report
- **THEN** the chart stays unversioned with Legacy and the client can update the report again

#### Scenario: Stale browser save
- **WHEN** an older browser that omits the chart write version sends a save that would discard chart options
- **THEN** the API returns a reload message and keeps the current options and revision

### Requirement: Historical chart compatibility
Historical runs SHALL use recorded results, labels, block IDs and configuration without querying to display. They SHALL preserve versioned chart defaults, explicit styles and asset revisions, with Automatic following the current surface. Old unversioned reports and runs SHALL retain their semantic bindings and style defaults. A chart-version failure SHALL leave its recorded data and other blocks accessible.

#### Scenario: Open an earlier run after changing a chart
- **WHEN** a run used a teal area chart and built-in map and later edits change the palette and map
- **THEN** the run continues to show the recorded chart settings, geometry and data, with no query sent

#### Scenario: Open a run with an unavailable chart version
- **WHEN** a saved run contains a chart whose configuration version is unavailable
- **THEN** the reader can open the run and see its other blocks and the unavailable chart's recorded data where present

#### Scenario: Open a legacy definition
- **WHEN** a saved report or run contains a horizontal bar chart with category, series, filters and sort and lacks ECharts settings
- **THEN** those fields and settings still determine the chart, and the document opens with legacy styling without requiring a save

### Requirement: Run again from chart history
Run again SHALL submit the previous prompt answers against the report revision currently saved and validate them before queuing a fresh run.

#### Scenario: Run again after changing a chart measure
- **WHEN** a run recorded Revenue with Year = 2024 and an editor later saves the chart with Quantity
- **THEN** opening the earlier run shows its recorded Revenue result without a data query
- **AND** choosing Run again starts a separate run of the saved revision that queries Quantity with Year = 2024

#### Scenario: The current report requires another answer
- **WHEN** the saved report adds a required prompt without a default and the previous answers cannot satisfy it
- **THEN** Run again reports the missing answer before queuing a run, and the reader can still view the original result

### Requirement: Chart renderer recovery and interactions
Charts SHALL resize with the report layout and respect reduced-motion preferences. Canvas and SVG SHALL provide keyboard-accessible chart data, eligible drill actions and enabled legend and zoom controls. Drill SHALL keep original field identities and typed values. Failed renders SHALL be isolated and provide a data view when results are available.

#### Scenario: Renderer failure in a report
- **WHEN** one chart fails to render in a report containing other blocks
- **THEN** the report remains usable, other blocks still display, and the failed chart offers its data in text form

#### Scenario: Drill from a chart with the keyboard
- **WHEN** a chart displays a drillable Year value for an identified model result and the reader activates it in the accessible data view
- **THEN** the chart drills with the same typed filter and row context as the corresponding unambiguous chart mark

#### Scenario: Native hierarchy navigation
- **WHEN** clicking a sunburst mark can navigate its visual hierarchy and also represents a model hierarchy value
- **THEN** the native gesture works and an explicit Drill action for the mark or data row performs the model drill

#### Scenario: Use legend and zoom by keyboard
- **WHEN** a reader tabs to the controls of a chart with legend selection and zoom enabled
- **THEN** the reader can toggle a named series and adjust zoom with either renderer

### Requirement: Chart field drop targets
A chart SHALL expose named role drop targets on the selected block or during a drag. A drop replaces a single binding or adds to a multi-binding role. Original charts retain axis, legend and plot assignments where those roles exist. Other charts identify a unique destination or offer a role choice. If an axis or legend cannot serve as a direct target, the block provides an equivalent named target.

#### Scenario: Axis with no native hit area
- **WHEN** an editor drags a compatible field onto an axis target of a chart whose native axis has no reliable hit area
- **THEN** its labelled block target accepts the field and shows the new binding in Properties

#### Scenario: Legacy chart plot drop
- **WHEN** an editor drops a measure on an original chart's plot
- **THEN** the builder adds it as a value where allowed
- **AND** a dimension dropped on the plot background fills an empty category first, then an available split role if compatible
- **AND** when neither role can accept the dimension the builder explains the refusal and keeps the bindings

### Requirement: Table field drop targets
The left and right thirds of a table column SHALL accept insertion at that edge and show a full-height insertion bar. The middle third SHALL accept replacement and display “Replace <column>”. An empty table SHALL accept a field as its first column.

#### Scenario: Drop on an empty table
- **WHEN** an editor drops a compatible field on an empty table
- **THEN** the builder inserts it as the first column

### Requirement: Crosstab field drop targets
Dropping a field on a crosstab's row-header band or column-header band SHALL insert it at the indicated position and show an insertion bar there. Dropping a measure on the data area SHALL add a value. Dropping a dimension on the data area SHALL add a row field.

#### Scenario: Drop on the crosstab data area
- **WHEN** an editor drops a dimension on the data area of a crosstab
- **THEN** the builder adds it as a row field

## MODIFIED Requirements

### Requirement: Chart blocks
A chart block SHALL use a supported template and SHALL be ready once its required roles and resources are configured. It SHALL use the field and value constraints of the selected template. Gauge uses a single numeric measure without a category.

#### Scenario: Invalid pie
- **WHEN** an editor adds a second measure to a pie chart
- **THEN** the builder refuses and explains that a pie shows one measure

#### Scenario: Sales by year and channel
- **WHEN** a column chart has Year as category, Channel as series and Net amount as measure
- **THEN** it draws one group of columns per year with one column per channel, and a legend naming the channels

### Requirement: Chart display limits
Category matrices and slices SHALL show at most 100 categories and 12 series. Other templates SHALL use at most 2,000 input records and 2,000 generated items and preserve whole groups in input order. Charts SHALL distinguish display omissions from server truncation and provide an accessible text equivalent. Multiple series SHALL have a legend by default and remain identifiable in the data view when it is hidden.

#### Scenario: Too many categories
- **WHEN** a column chart's query returns 150 products
- **THEN** it draws the first 100 and says it is showing 100 of 150

#### Scenario: Suppress a visible legend
- **WHEN** an editor hides the legend on a chart with multiple series
- **THEN** its accessible text equivalent still names each series

#### Scenario: Graph cap includes derived nodes
- **WHEN** drawing another edge and its new endpoints would exceed the generated item limit
- **THEN** the edge and endpoints are omitted as a group and the chart reports the omission

### Requirement: Incomplete blocks
A block that is not yet ready (an empty table, a chart missing a required binding or resource, a crosstab without rows or measures) SHALL be saveable. It SHALL say what it still needs in the builder, SHALL show "Not set up yet" in the viewer, and SHALL never send a query.

#### Scenario: Chart without a measure
- **WHEN** an editor saves a report whose chart has a category but no measure
- **THEN** the save succeeds, and the viewer shows that block as not set up while the other blocks show data

### Requirement: Builder feedback
Blocks SHALL re-query shortly after an Editing change that affects the query. Rendering-only changes SHALL reuse the current result. Leaving Editing with unsaved changes SHALL go through the app's unsaved changes guard. Editing SHALL only be reachable by editors and admins. Viewers who open its URL SHALL see a not-authorised message.

#### Scenario: Unsaved changes
- **WHEN** an editor changes a block and chooses Reading without saving
- **THEN** the app asks Save, Don't save or Cancel

#### Scenario: Opening File keeps changes
- **WHEN** an editor changes a block, opens File › Reports and comes back
- **THEN** the change is still there and nothing asked to save

#### Scenario: Preview a new style
- **WHEN** an editor applies a palette or label style to a chart with a loaded result
- **THEN** the preview updates and the builder sends no new query for that edit

### Requirement: Dimension aggregation in reports
In the report editor, a dimension in a role that accepts measures SHALL offer an aggregation control in the Properties pane when its column or part is selected, in the block's role list, and in the block's context menu. The control SHALL offer None (each value) plus the aggregations the query engine accepts for that dimension. Choosing one SHALL store `<dimensionId>~<aggregation>` in place of the dimension. Choosing None SHALL store the plain dimension id again. Where a role accepts only measures, None SHALL not be offered. The change SHALL keep the field's position and SHALL be one undo step.

#### Scenario: Sum list price by brand
- **WHEN** an editor has Brand and List price in a table and chooses Sum on List price
- **THEN** the column reads "List price (Sum)" and the table shows one row per brand

#### Scenario: Back to each value
- **WHEN** the editor chooses None on "List price (Sum)"
- **THEN** the column reads "List price" and lists each price again

#### Scenario: Dropped onto values
- **WHEN** an editor drops the numeric dimension List price onto a column chart's named Values target
- **THEN** the chart adds "List price (Sum)" to Values and keeps its category and split bindings
- **AND** dropping the text dimension Brand on that target in a chart with room for another value adds "Brand (Count distinct)"

#### Scenario: Apply a style during a coordinated refresh
- **WHEN** an editor changes a chart colour while a report refresh for the same query inputs is in flight
- **THEN** the style edit starts no query and leaves that refresh active
- **AND** when the refresh succeeds the chart uses its new result and the chosen colour, and the report shows the completed refresh time

### Requirement: Drop zones
Fields SHALL be droppable on block-specific targets, the report filter bar, and block filters. An incompatible drop SHALL show a reason at the pointer. Dropping a hierarchy SHALL add its top level. For a selected block, Properties SHALL list the fields in each role and allow reorder and removal, with a keyboard-accessible "Add field" menu.

#### Scenario: Measure dropped on rows
- **WHEN** an editor drags a measure over a crosstab's row-header band
- **THEN** the drop is refused, and the builder says rows take dimensions

#### Scenario: Insert a column between two others
- **WHEN** an editor drops Year onto a table showing Category and Net amount, on the right edge of Category
- **THEN** a full-height bar marks the gap while dragging, and the table's columns become Category, Year, Net amount

#### Scenario: Replace a column
- **WHEN** an editor drops Brand on the middle of a table's Subcategory column
- **THEN** the marker says "Replace Subcategory" while dragging, and Brand takes Subcategory's place, keeping its width and alignment but not its header text or format

#### Scenario: Replace a chart's axis
- **WHEN** an editor drops Month on the axis of a column chart whose axis is Year
- **THEN** the chart's axis becomes Month

### Requirement: Turn into
An editor SHALL be able to turn a block into a table, a crosstab, or any supported chart template from its context menu or the Properties pane. The block SHALL keep its title, position, size, and the filters and settings the new type allows. The change SHALL be undoable. KPI blocks SHALL NOT offer Turn into, and no block SHALL turn into a KPI.

#### Scenario: Table to column chart
- **WHEN** an editor turns a table of Category, Year and Net amount into a column chart
- **THEN** the chart has Category as its axis, Year as its series and Net amount as its value

#### Scenario: KPI has no Turn into
- **WHEN** an editor opens a KPI block's context menu
- **THEN** it offers no Turn into

### Requirement: Turn into keeps fields
Turning a block into another type SHALL keep every field the new type can hold. The builder SHALL match roles first, then fill compatible slots in display order. Original charts place dimensions in category then series and measures in values. Omitted field sorts are dropped. Max rows carries over where supported and Rows per page between tables and crosstabs. The builder SHALL identify fields, filters, limits and explicit options it leaves out.

#### Scenario: Chart to pie loses a measure
- **WHEN** an editor turns a column chart with Quantity and Net amount into a pie
- **THEN** the pie shows Quantity, and the builder says Net amount was left out

#### Scenario: Table to crosstab keeps its row options
- **WHEN** an editor turns a table with Max rows 20 and Rows per page 10 into a crosstab
- **THEN** the crosstab has Max rows 20 and Rows per page 10, and nothing is reported as left out

#### Scenario: Undo an incompatible chart option discard
- **WHEN** an editor turns a chart with an explicit Cartesian axis option into a gauge and undoes the conversion
- **THEN** the previous chart, fields and axis option are restored

### Requirement: Part selection
In Editing, the selection SHALL be the report, a block, or a part of a block. Parts SHALL include table columns, chart roles and series, and crosstab row fields, column fields and values. The first click SHALL select the block. A click on a part of the selected block or its named equivalent SHALL select and highlight that part. A table column highlight SHALL cover the full column.

#### Scenario: Two clicks to a column
- **WHEN** an editor clicks the List price header of an unselected table, then clicks it again
- **THEN** the first click selects the table, and the second selects the List price column and highlights it top to bottom

#### Scenario: Select a chart's legend
- **WHEN** an editor clicks the legend or equivalent Legend target of a selected column chart that has Channel as its series
- **THEN** the legend is selected and Properties shows the Channel legend settings
