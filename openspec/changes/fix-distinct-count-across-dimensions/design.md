# Design

Use the dimensions-only root selection for a derived Count distinct whose normal pass cannot reach every grouping and filter dimension. Include the counted dimension's own table when selecting the root and building the final joins. The aggregate still reads the original column, so repeated fact rows do not inflate the number of distinct values.

The resolver identifies synthetic dimension measures before planning. Explicit model measures, including aggregation overrides on those measures, keep their own starting tables. Other dimension aggregations keep their current grain rules.

The detail query's existing tie-breaker picks a consistent root when multiple tables reach all the requested dimensions. Reusing that exact ordering keeps grouped counts aligned with the detail rows. Under one-to-many traversal, ordinary counts or sums could multiply values, so the fallback applies to Count distinct.
