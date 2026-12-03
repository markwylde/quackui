# Spec Delta

## MODIFIED Requirements

### Requirement: Turn into
An editor SHALL be able to turn a block into a table, a crosstab, or a column, bar, line or pie chart, from its context menu or the properties panel. The block SHALL keep its title, position, size, and the filters and settings the new type allows. The change can be undone. KPI blocks SHALL NOT offer Turn into, and no block SHALL turn into a KPI.

#### Scenario: Table to column chart
- **WHEN** an editor turns a table of Category, Year and Net amount into a column chart
- **THEN** the chart has Category as its axis, Year as its series and Net amount as its value

#### Scenario: KPI has no Turn into
- **WHEN** an editor opens a KPI block's context menu
- **THEN** it offers no Turn into
