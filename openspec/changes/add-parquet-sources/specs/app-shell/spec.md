# Spec Delta

## MODIFIED Requirements

### Requirement: Home
File › Home SHALL show:
- start actions for the user's role (New report; for admins also New model and Add a data file);
- recently opened documents, with Reopen last session;
- a Needs attention list of models that need review and sources that are missing or in error;
- recent runs.

#### Scenario: Reopen last session
- **WHEN** a user signs out with three documents open, signs in again and chooses Reopen last session
- **THEN** the same three documents open as tabs and the one that was active is shown

#### Scenario: Needs attention
- **WHEN** a model is `needs_review`
- **THEN** File › Home lists it under Needs attention and choosing it opens File › Models with it selected
