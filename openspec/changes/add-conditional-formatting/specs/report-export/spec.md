# Spec Delta

## ADDED Requirements

### Requirement: Formatting in exports
XLSX exports SHALL show matched highlight rules and colour scales as light-theme cell styles, keep bold, and attach each matched rule's note, or else its condition, to its cell without changing the value. PDF and Print SHALL highlight as the viewer does in light theme. CSV SHALL hold values only. Run exports SHALL use the formatting the run recorded. This styling is in addition to the number formats and bold headers of any XLSX export.

#### Scenario: Highlight in Excel
- **WHEN** a negative margin with an icon-only "Loss" rule is exported as XLSX
- **THEN** the cell is a number with the negative style and a comment "Loss"

#### Scenario: CSV
- **WHEN** the same table is exported as CSV
- **THEN** the file holds only the values
