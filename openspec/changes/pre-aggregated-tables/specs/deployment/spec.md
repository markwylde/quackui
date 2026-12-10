# Spec Delta

## MODIFIED Requirements

### Requirement: Data and upload volumes
The API container SHALL mount a host data directory at `/data`, a persistent volume at `/uploads` and a persistent volume at `/aggregates`, and Postgres data SHALL persist in a named volume across restarts.

#### Scenario: Data survives restart
- **WHEN** the user runs `docker compose down` then `docker compose up -d`
- **THEN** user accounts, other Postgres records and files in `/uploads`, `/aggregates` and `/data` are still present

#### Scenario: Host data directory
- **WHEN** the user places a file in the repository's `./data` directory on the host
- **THEN** the file is visible to the API container under `/data`

### Requirement: Writable storage on a fresh clone
On startup the API SHALL ensure `/data/samples`, `/uploads` and `/aggregates` exist and are writable by the user the application runs as, whether or not `./data` existed on the host and whatever host user owns it, without changing ownership of anything else under `/data`.

#### Scenario: Missing data directory
- **WHEN** the stack starts on a fresh clone where `./data` does not exist
- **THEN** samples are generated successfully

#### Scenario: Different host user
- **WHEN** `./data` is owned by a host user whose uid differs from the container's default
- **THEN** samples are generated successfully and files outside `/data/samples` keep their ownership

#### Scenario: Private data folder
- **WHEN** `./data` is owned by another host user with mode `0700` and `QUACKUI_UID` is not set
- **THEN** the API runs as that folder's owner and samples are generated successfully

#### Scenario: Run user without access
- **WHEN** `QUACKUI_UID` is set to a user that cannot traverse `/data`
- **THEN** the API container exits at startup with a message explaining how to fix it, and nothing under `/data` changes owner

#### Scenario: Symlinked samples directory
- **WHEN** `/data/samples` is a symbolic link
- **THEN** the API refuses to start and nothing at the link's target is created, changed or deleted

#### Scenario: Aggregates volume writable
- **WHEN** the stack starts with a fresh `aggregates` volume
- **THEN** an aggregate can be built and its file is owned by the run user
