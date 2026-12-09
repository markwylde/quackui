# Spec Delta

## ADDED Requirements

### Requirement: Favourite and tag commands
On File › Reports, `workspace.filterList` SHALL accept `favourites` (true or false) and `tag` (a tag, or "" for any, ignoring case), SHALL return once the list shows the new filters' results, and `workspace.listState` SHALL report them. Other File lists SHALL reject them.

#### Scenario: Filter favourites by command
- **WHEN** an agent on File › Reports runs `workspace.filterList` with `favourites: true`
- **THEN** the page shows only the person's favourites and `workspace.listState` reports `favourites: true`

#### Scenario: Search then read
- **WHEN** an agent runs `workspace.filterList` with `query: "churn"` and then `workspace.listState`
- **THEN** the ids are the search's results, not the list before searching

#### Scenario: Unsupported filter elsewhere
- **WHEN** an agent on File › Runs runs `workspace.filterList` with `tag: "Finance"`
- **THEN** the command fails with `invalid_input`

### Requirement: Favourite, tag and search report commands
`reports.list` SHALL accept `q` and return each result's match. `reports.setFavourite` and `reports.setTags` SHALL act under the same rules and permissions as the page, return the resulting favourite state or tags, and refresh the visible list and preview.

#### Scenario: Tag by command without edit
- **WHEN** an agent runs `reports.setTags` on a report the person can view but not edit
- **THEN** the command fails with the API's forbidden error and the tags are unchanged

#### Scenario: Star by command
- **WHEN** an agent runs `reports.setFavourite` with `favourite: true` and then `false`
- **THEN** each returns the new state and File › Reports shows the star accordingly
