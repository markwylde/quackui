## Why

Only model measures can be aggregated. A number column modelled as a dimension, such as List price, Unit cost or Quantity on hand, can only be listed value by value. Report authors expect to total, average or take the max of any field in the report. Making the user go back to the model and add a measure for each column is a dead end for everyone except admins.

## What changes

- A dimension can be aggregated in a report. It is stored as `<dimensionId>~<aggregation>`, the same ref form measures already use for their aggregation override.
- The query engine reads such a ref as a measure over the dimension's column:
  - number dimensions allow Sum, Average, Min, Max, Count and Count distinct;
  - other dimensions allow Min, Max, Count and Count distinct.
- In the report editor, a dimension in a table's Columns has an aggregation control (chip caret, Properties select, context menu) offering **None** plus its aggregations. An aggregated dimension can go back to None.
- Dropping a dimension onto a Values zone adds it aggregated: Sum for numbers, Count distinct otherwise.

## Capabilities

### Modified
- `query-engine`: aggregation override covers dimensions.
- `reports`: dimension aggregation in the editor.

## Impact

- `packages/shared` (ref parsing), `packages/query` (resolution), `packages/report` (field index), `apps/web` (aggregation choices, Properties, drops).
- There are no API, schema or migration changes. Stored reports remain valid.
