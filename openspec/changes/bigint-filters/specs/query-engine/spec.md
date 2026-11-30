## ADDED Requirements

### Requirement: Exact number filters
A filter on a number field SHALL accept, besides JSON numbers, the strings results use for numbers: a plain decimal (optional `-`, no exponent or extra leading zeros) of more than 15 significant digits, trailing zeros included, or `NaN`, `Infinity` or `-Infinity`. Any other string SHALL be refused.

On an integer or decimal field, a decimal string SHALL be compared exactly for every operator. This SHALL hold whatever JSON numbers are in the same filter (those keep their own comparison), and for values the field's type can't hold.

#### Scenario: Integer beyond 2^53
- **WHEN** a BIGINT dimension holds 9007199254740992 and 9007199254740993 and is filtered `eq` "9007199254740993"
- **THEN** only the row with 9007199254740993 is returned

#### Scenario: Mixed list
- **WHEN** that dimension is filtered `in` [5, "9007199254740993"], or `not_in` the same
- **THEN** 9007199254740992 is not treated as listed, and 5 and 9007199254740993 are; `not_in` keeps nulls

#### Scenario: Mixed range
- **WHEN** that dimension is filtered `between` 0 and "9007199254740992"
- **THEN** 9007199254740993 is not returned

#### Scenario: Long decimal
- **WHEN** a DECIMAL dimension is filtered by a value of more than 15 significant digits that a query returned as a string
- **THEN** only that value matches

#### Scenario: Measure filter
- **WHEN** a query filters a sum by a string it returned for that sum
- **THEN** the group with that sum is returned, and groups whose sum differs by 1 are not

#### Scenario: Value the type can't hold
- **WHEN** an INTEGER dimension is filtered `lt`, `eq` or `ne` "9007199254740993", or a BIGINT one `gt` "9007199254740992.5"
- **THEN** `lt` matches every non-null row, `eq` none, `ne` all, and `gt` those from 9007199254740993 up, without an error

#### Scenario: Not a number
- **WHEN** a number field is filtered by "abc", "5" or "1e20"
- **THEN** the API answers 400 `invalid_query` naming the field
