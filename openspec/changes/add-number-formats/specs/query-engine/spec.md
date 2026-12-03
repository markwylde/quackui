# Spec Delta

## MODIFIED Requirements

### Requirement: Result format
A result SHALL list columns (field id, label, role, kind, DuckDB type, whether it is masked for the caller, and the model default format it inherits, if any) and rows as arrays in column order. Integers SHALL be JSON numbers within ±2^53 and strings beyond; decimals numbers when they have at most 15 significant digits, else strings; non-finite floats strings; booleans booleans; dates `YYYY-MM-DD`; timestamps ISO 8601 (`Z` only for time-zone-aware types). It SHALL include SQL, parameters, row count, truncation, duration, model version and cache status.

#### Scenario: Typed columns
- **WHEN** a query asks for year and sales quantity
- **THEN** the columns name both fields with their roles and types, and each row is `[year, quantity]` with numbers

#### Scenario: Inherited default format
- **WHEN** a query asks for Net amount, whose measure defaults to Currency GBP, and for "Net amount (Count)"
- **THEN** the Net amount column carries the Currency GBP format and the count column carries none
