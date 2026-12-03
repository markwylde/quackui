# Spec Delta

## MODIFIED Requirements

### Requirement: Values in files
CSV files SHALL contain unformatted values: numbers with a period decimal separator and no grouping, dates in ISO 8601, booleans as `true` or `false`, and empty fields for no value. XLSX files SHALL store numbers, dates and booleans as typed cells, apply the effective format of each table column, crosstab field and chart field as a cell format, and never reduce stored precision. Numbers too large or precise to store exactly SHALL be stored as text.

#### Scenario: Formatted column
- **WHEN** a column shown with two decimals and thousands separators holds 1234567.891
- **THEN** the CSV field is `1234567.891` and the XLSX cell holds 1234567.891 displayed as `1,234,567.89`

#### Scenario: Large identifier
- **WHEN** a result holds the integer 9007199254740993
- **THEN** the exported value keeps every digit

## ADDED Requirements

### Requirement: Value formats in files
In XLSX, Currency SHALL become a cell format with the currency's symbol, grouping and decimals; Custom SHALL become its pattern with all literal text quoted; Compact SHALL become a grouped number with its decimals. Crosstab cells and totals SHALL use their measure's format, and row and column headers their dimension's. PDF and Print SHALL show values as the viewer does, in the renderer's locale for PDF. CSV SHALL be unaffected.

#### Scenario: Currency in XLSX
- **WHEN** a table whose Net amount defaults to Currency GBP with 2 decimals is exported as XLSX
- **THEN** the cell holds 1234.5 displayed as `£1,234.50`

#### Scenario: Custom pattern in XLSX
- **WHEN** a crosstab measure with the pattern `#,##0.0,,"M"` is exported as XLSX
- **THEN** its cells and totals use that cell format and hold unscaled values

#### Scenario: Crosstab headers in PDF
- **WHEN** a crosstab whose Order date column field is shown as Month is exported as PDF or XLSX
- **THEN** its column headers read like `Mar 2024`

#### Scenario: Compact in XLSX
- **WHEN** a Compact column with 1 decimal holding 1234567 is exported as XLSX
- **THEN** the cell holds 1234567 displayed as `1,234,567.0`

#### Scenario: CSV unchanged
- **WHEN** the same table is exported as CSV
- **THEN** the field is `1234.5`
