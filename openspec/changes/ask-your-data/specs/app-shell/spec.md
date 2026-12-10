# Spec Delta

## MODIFIED Requirements

### Requirement: Home
File › Home SHALL show:
- start actions for the user's role (New report, and Ask your data when asking is available; for admins also New model and Add a data file);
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

#### Scenario: Ask your data start action
- **WHEN** an editor opens File › Home on a server with an AI provider configured
- **THEN** an Ask your data start action is shown and choosing it opens File › New with the question box focused

#### Scenario: No provider
- **WHEN** an editor opens File › Home on a server with no AI provider configured
- **THEN** no Ask your data start action is shown

#### Scenario: Viewer
- **WHEN** a viewer opens File › Home on a server with an AI provider configured
- **THEN** no Ask your data start action is shown
