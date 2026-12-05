## MODIFIED Requirements

### Requirement: Formula language
A formula SHALL support:
- number, text, boolean, `null` and `date("YYYY-MM-DD")` literals, and bracketed field references;
- `+ - * /`, comparisons, `and`, `or`, `not` and parentheses;
- `if`, `coalesce`, `nullif`, `is_null`, `abs`, `round`, `floor`, `ceil`;
- `concat`, `upper`, `lower`, `trim`, `length`, `substring`, `contains`, `replace`, `left`, `right`;
- `year`, `quarter`, `month`, `day`, `days_between`, `date_trunc`, `date_add`, `weekday`, `iso_week`, `iso_year`;
- in measure calculations, the analytic functions `running_total`, `rank`, `percent_of_total`, `previous` and `year_ago`.

#### Scenario: Price band
- **WHEN** a dimension is defined as `if([List price] >= 100, "Premium", "Standard")`
- **THEN** it is accepted as a text dimension

#### Scenario: Share of total
- **WHEN** a measure is defined as `percent_of_total([Net amount])`
- **THEN** it is accepted as a number measure

### Requirement: Measure calculations
A measure calculation SHALL combine literals and aggregates: references to measures, optionally with another allowed aggregation; other measure calculations; `sum`, `avg`, `min`, `max`, `count` or `count_distinct` over one dimension or dimension calculation, as that aggregation allows its type; and analytic functions over those. A field used outside an aggregate that is not a measure SHALL be rejected, except as an analytic function's dimension argument, and aggregates SHALL not be nested.

#### Scenario: Ratio of aggregates
- **WHEN** a measure is defined as `[Margin] / [Net amount]`
- **THEN** each group's value is that group's total margin divided by its total net amount, not an average of row ratios

#### Scenario: Sum of a row calculation
- **WHEN** a measure is defined as `sum([Line value])`
- **THEN** each group sums the line value of its rows

#### Scenario: Growth on last year
- **WHEN** a measure is defined as `[Net amount] / year_ago([Net amount], [Year]) - 1`
- **THEN** it is accepted, with Year as a dimension argument rather than a value
