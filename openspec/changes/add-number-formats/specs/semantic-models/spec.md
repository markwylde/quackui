# Spec Delta

## MODIFIED Requirements

### Requirement: Dimension and measure shape
A dimension SHALL name a table column and a kind: `text`, `number`, `date` or `boolean`. A measure SHALL name a table column, or a row count, with an aggregation (`sum`, `avg`, `min`, `max`, `count` or `count_distinct`) and an additivity: `additive`, `semi_additive` over a date dimension, or `non_additive`. A dimension or measure MAY have a default value format. Joins SHALL be many-to-one relationships to dimension tables, possibly across sources. Hierarchies SHALL list dimensions from coarse to fine.

#### Scenario: Invalid aggregation rejected
- **WHEN** a save includes a measure with aggregation `median`
- **THEN** the save is rejected with 400

#### Scenario: Invalid default format rejected
- **WHEN** a save includes a measure whose default format is a Custom pattern `0 units`
- **THEN** the save is rejected with 400

## ADDED Requirements

### Requirement: Default formats
Admins SHALL be able to set or clear the default format of a dimension or measure in the model editor, with the same choices as a report column: number formats for measures and number dimensions, date formats for date dimensions and date measures, and none for text and boolean dimensions. Defaults SHALL be versioned with the model and kept through refresh and merging of concurrent edits.

#### Scenario: Set a default
- **WHEN** an admin sets Net amount's default format to Currency GBP and saves
- **THEN** the new model version has it, and reports showing Net amount without their own format show `£` values

#### Scenario: Refresh keeps defaults
- **WHEN** a model with a Currency default on Net amount is refreshed from its source
- **THEN** Net amount keeps its default format

### Requirement: Default format fits the dimension
A dimension whose default format does not fit its kind SHALL be a validation problem that blocks saving, and changing a dimension's kind in the editor SHALL clear a default that no longer fits.

#### Scenario: Kind change clears a date default
- **WHEN** an admin changes a date dimension with the default Month to `text`
- **THEN** its default format is cleared

#### Scenario: Mismatched default rejected
- **WHEN** a save includes a text dimension with the default Currency USD
- **THEN** the save is rejected with a problem naming the dimension

### Requirement: Default format write protection
A client that does not declare support for value formats SHALL not be able to save a model that has default formats. The API SHALL answer 409 `unsupported_write_features` and leave the model unchanged.

#### Scenario: Outdated model editor
- **WHEN** a model editor loaded before this feature saves a model whose measures have default formats
- **THEN** the save is refused and the defaults remain
