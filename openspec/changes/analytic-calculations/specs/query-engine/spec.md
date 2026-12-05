## MODIFIED Requirements

### Requirement: Filters
A filter SHALL name a field, an operator (`eq`, `ne`, `in`, `not_in`, `lt`, `lte`, `gt`, `gte`, `between`, `contains`, `starts_with`, `is_null`, `not_null`, `in_period`) and values matching the field's kind; `contains` and `starts_with` apply to text only, `in_period` to date dimensions only. Dimension filters SHALL apply before aggregation in every pass, measure filters to the merged result. A measure filter on a calculation that uses an analytic function, directly or through another calculation, SHALL be refused with 400 `invalid_query` naming it. `ne` and `not_in` SHALL keep nulls; other comparisons SHALL exclude them. Values SHALL be bound as parameters.

#### Scenario: Dimension filter in every pass
- **WHEN** a query of sales and returns by category is filtered to year 2024
- **THEN** both measures count only 2024 rows

#### Scenario: Negative filter keeps unknowns
- **WHEN** a query filters category `ne` "Toys" and some rows have no category
- **THEN** the null-category group is still returned

#### Scenario: Injection attempt
- **WHEN** a filter value is `'; DROP TABLE sales; --`
- **THEN** it is compared as a literal string and the query returns normally

#### Scenario: Period on a text field
- **WHEN** `in_period` is applied to a text field or given an unknown period
- **THEN** the API answers 400 `invalid_query` naming the field


#### Scenario: Filter on an analytic calculation
- **WHEN** a query filters a `rank([Quantity])` calculation `lte` 3
- **THEN** the API answers 400 `invalid_query` naming that calculation, and nothing runs
