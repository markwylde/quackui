# Spec Delta

## MODIFIED Requirements

### Requirement: Enforcement on every path
The server SHALL apply the effective row filter to every read of a model's data: queries, batches, detail rows, filter and prompt value lists, drill, totals, refresh, runs, exports, browser commands and MCP tools. No request field SHALL disable, replace or widen it. It SHALL apply before aggregation, to every part of a query, in addition to report and block filters.

#### Scenario: Value picker
- **WHEN** a UK-restricted user opens the Country value list
- **THEN** only "UK" is offered

#### Scenario: Filter cannot widen
- **WHEN** that user queries with Country is "France"
- **THEN** the result has no matching rows

#### Scenario: Totals and latest values
- **WHEN** that user views crosstab totals and a stock-level measure without its date
- **THEN** totals cover only UK rows, and the latest date is chosen among UK rows

#### Scenario: Detail rows
- **WHEN** that user opens the detail rows behind a grand total
- **THEN** only UK rows are listed

#### Scenario: MCP query
- **WHEN** that user queries through the MCP `query_model` tool
- **THEN** only UK rows are returned
