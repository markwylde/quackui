# Spec Delta

## ADDED Requirements

### Requirement: Case matching in text filters
Report and block filters with `contains` or `starts_with` SHALL carry the query engine's `ignoreCase` setting to every query they filter, and a prompt SHALL apply its filter's setting to the viewer's answer. A saved filter without the setting SHALL keep matching case-sensitively. A true `ignoreCase` on another operator SHALL be reported as a problem with that filter. Descriptions of report filters and prompts SHALL say when the filter ignores case.

#### Scenario: Saved filter unchanged
- **WHEN** a report saved before this change with Brand contains "abc" is opened
- **THEN** it returns the same rows as before, and "ABC Toys" is not among them

#### Scenario: Block filter ignoring case
- **WHEN** a block filter Brand contains "abc" ignores case
- **THEN** that block shows "ABC Toys"

#### Scenario: Prompt answer ignoring case
- **WHEN** a prompt Brand contains ignores case and the viewer answers "abc"
- **THEN** the blocks show "ABC Toys"

#### Scenario: Description
- **WHEN** a report filter Brand contains "abc" ignores case
- **THEN** its description reads "Brand contains abc (any case)", and without the setting "Brand contains abc"

#### Scenario: Prompt description
- **WHEN** a report with that prompt answered "abc" is exported
- **THEN** the prompt's fact reads "Brand contains abc (any case)"

#### Scenario: Saved and reopened
- **WHEN** a report with a filter that ignores case is saved and opened again
- **THEN** the filter still ignores case

### Requirement: Case setting write protection
A client that does not declare support for case-insensitive filters SHALL not be able to save a report that has a filter ignoring case, or save over one. The API SHALL answer 409 `unsupported_write_features` naming the missing feature and leave the report unchanged. Reports without such filters SHALL save as before.

#### Scenario: Outdated editor
- **WHEN** an editor tab loaded before this feature saves over a report whose filter ignores case
- **THEN** the save is refused with `unsupported_write_features` and the filter still ignores case

### Requirement: Match case in the filter editor
The filter editor SHALL show a "Match case" checkbox for `contains` and `starts_with` only. A filter newly given one of those conditions SHALL start with the box clear, ignoring case. A saved filter without the setting SHALL show the box ticked, and saving it untouched SHALL not change it. Changing between the two conditions SHALL keep the choice; changing to another condition SHALL drop it, and changing back SHALL start with the box clear.

#### Scenario: New filter ignores case
- **WHEN** an editor adds a filter on Brand, chooses "contains" and types "abc"
- **THEN** "Match case" is clear and the saved filter matches "ABC Toys"

#### Scenario: Ticking Match case
- **WHEN** the editor ticks "Match case" on that filter and saves
- **THEN** the filter no longer matches "ABC Toys"

#### Scenario: Existing filter shown as case-sensitive
- **WHEN** an editor opens a filter saved before this change with "contains"
- **THEN** "Match case" is ticked, and saving without changes leaves the filter as it was

#### Scenario: Other conditions
- **WHEN** the condition is changed from "contains" to "is"
- **THEN** the checkbox is not shown and the saved filter has no case setting

#### Scenario: Between the text conditions
- **WHEN** the editor ticks "Match case" on a "contains" filter and changes the condition to "starts with"
- **THEN** "Match case" stays ticked

#### Scenario: Back to a text condition
- **WHEN** the condition of a saved case-sensitive "contains" filter is changed to "is" and back to "contains"
- **THEN** "Match case" is clear
