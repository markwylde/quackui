# Spec Delta

## MODIFIED Requirements

### Requirement: Enforcement on every path
The server SHALL apply column access to every read of a model's data: queries, batches, detail rows, value lists, drill, totals, SQL preview, refresh, runs, alerts, deliveries, exports, API tokens, browser commands and MCP tools. No request field SHALL widen it. Cached results SHALL be shared only between users with the same column access. Error messages and details to a user SHALL NOT name fields hidden from them unless the request or report named them.

#### Scenario: Cache
- **WHEN** an admin runs a query that a masked user then repeats
- **THEN** the second result is masked

#### Scenario: Export
- **WHEN** a masked user exports a block with the field to CSV or XLSX
- **THEN** its cells hold "•••"

#### Scenario: Detail rows
- **WHEN** a masked user opens detail rows that list the field
- **THEN** its values are "•••", and the column is never read

#### Scenario: MCP description
- **WHEN** a masked user describes the model through the MCP `describe_model` tool
- **THEN** the masked field and the fields depending on it are not listed
