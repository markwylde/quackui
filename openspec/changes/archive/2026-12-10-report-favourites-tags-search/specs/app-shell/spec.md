# Spec Delta

## MODIFIED Requirements

### Requirement: Home
File › Home SHALL show:
- start actions for the user's role (New report; for admins also New model and Add a data file);
- recently opened documents, with Reopen last session;
- the user's favourite reports, as Favourites on Home describes;
- a Needs attention list of models that need review and sources that are missing or in error;
- recent runs.

#### Scenario: Reopen last session
- **WHEN** a user signs out with three documents open, signs in again and chooses Reopen last session
- **THEN** the same three documents open as tabs and the one that was active is shown

#### Scenario: Needs attention
- **WHEN** a model is `needs_review`
- **THEN** File › Home lists it under Needs attention and choosing it opens File › Models with it selected

## ADDED Requirements

### Requirement: Favourites on Home
File › Home SHALL list up to 8 of the user's favourite reports that they can view, by name, each opening in Reading, with a link to File › Reports filtered to Favourites when there are more. Once their reports have loaded and there are none, it SHALL explain how to star a report.

#### Scenario: Favourites on Home
- **WHEN** a user who starred "Sales overview" opens File › Home and chooses it under Favourites
- **THEN** Sales overview opens as a document in Reading

#### Scenario: No favourites
- **WHEN** a user with no favourites opens File › Home
- **THEN** once their reports have loaded, Favourites explains how to star a report

#### Scenario: Favourite no longer visible
- **WHEN** a user's favourite report moves to a folder they cannot view
- **THEN** File › Home no longer lists it under Favourites
