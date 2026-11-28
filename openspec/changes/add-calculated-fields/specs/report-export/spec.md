# Spec Delta

## ADDED Requirements

### Requirement: Calculations in exports
CSV, XLSX, PDF and Print SHALL show calculated fields' computed values under their labels, for live and run exports, never as spreadsheet formulas. A run export SHALL use the values and labels recorded with the run.

#### Scenario: Calculated column
- **WHEN** a table with Margin % is exported as XLSX
- **THEN** the column is headed Margin % and holds numbers, not formulas

#### Scenario: Formula changed after a run
- **WHEN** a calculation is edited after a run and the run is exported
- **THEN** the file holds the run's values and labels
