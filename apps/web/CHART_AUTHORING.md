# Author report charts

In Editing, choose **Insert** then **Chart**. Search the catalogue or select a template to see its accepted field types, required and optional roles, and row limits. A chart can be saved before its bindings are complete.

Use the labelled targets on a selected chart or the **Add** buttons in **Properties → Data** to assign fields. On a column, horizontal bar, line or pie chart, a plot-background drop sends measures to Values and fills Category before Legend for dimensions. Drop a dimension on the named Values target to aggregate it. A numeric dimension defaults to Sum. A nonnumeric dimension defaults to Count distinct. When a specialised chart has several valid roles for a background drop, select the intended role.

**Turn into** keeps compatible fields and settings and lists what was left out. Undo restores the former chart. Map charts can use the local Natural Earth world geometry or an inline GeoJSON FeatureCollection with a unique feature property for matching region keys.

**Properties → Appearance** controls the preset, renderer and common options for the selected chart. Automatic follows the current light or dark surface. Previously saved charts without a configuration use Legacy. Reset a preset without clearing your other appearance settings. For the named colour presets, a midpoint on a scale switches from sequential to diverging colours.

## Advanced options

Choose **Properties → Advanced** to edit the same set of authored overrides in the Tree or JSON view.

- Search the Tree for a path such as `axisLabel.fontSize`, choose the matching result, and enter a JSON value. For nested component arrays, choose a concrete index and confirm the component ID. **Set draft value** writes to the draft. **Clear draft value** returns that path to inheritance when applied.
- In JSON, enter an ECharts-shaped option object. Include IDs when naming components or series. The first model series of an original chart uses `model:` followed by its measure ID. A specialised categorical series uses its Values slot ID after the same prefix. `category-axis`, `value-axis` and `legend` name the common Cartesian components.
- **Apply** validates the whole draft in a single undoable edit. Correct any path shown in the message and apply again. **Discard draft** restores the saved overrides. **Reset options** clears the authored overrides and retains the selected preset.

Data bindings stay under Data. Supported supplemental Cartesian datasets can refer to the generated model data through `$primary`. Use declarative options and approved local assets. Chart tooltips support text tokens such as `{name}`, `{series}` and `{value}`.

In Reading, **Show chart data** opens the accessible values and eligible drill actions. When configured, the keyboard legend and zoom controls are available with Canvas and SVG. Hierarchy plot gestures navigate the visual hierarchy, while explicit actions on data rows drill through the model.
