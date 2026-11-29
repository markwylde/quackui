# Spec Delta

## MODIFIED Requirements

### Requirement: Missing and changed files
A source SHALL become `ready` only after a successful introspection.
- **Missing:** a registered source whose file is no longer present, whether it is a data-folder file or an upload, SHALL be marked `missing` and kept with its last catalog.
- **Re-introspected:** a source SHALL be introspected again when its file reappears, when its size or modification time changes, and on every scan while it is in `error`.

#### Scenario: File removed
- **WHEN** a discovered file is deleted from `./data` and a rescan runs
- **THEN** its source shows status `missing` and still shows its last known tables

#### Scenario: Error retried
- **WHEN** a file could not be opened because another process held it for writing, and the lock is later released without the file changing
- **THEN** the next scan introspects it and it becomes `ready`

#### Scenario: Uploaded file removed
- **WHEN** an uploaded source's file is removed from the uploads volume and a rescan runs
- **THEN** the source shows status `missing`

#### Scenario: File modified
- **WHEN** a table is added to a discovered file and a rescan runs
- **THEN** the source's catalog includes the new table

## ADDED Requirements

### Requirement: Refresh of changed ready sources
When the file of a `ready` source changes and its catalog evidence is current, a scan SHALL compare the file's structure with the source's schema fingerprint before it collects any statistics. With the same structure the source SHALL stay `ready`, with its last catalog, until the new catalog and statistics replace it. With a different structure, or when it can't be compared, it SHALL be `pending` until introspected. A failed introspection SHALL leave it in `error`.

#### Scenario: Data refreshed with the same structure
- **WHEN** rows are added to the file of a ready source and a scan runs
- **THEN** the source is `ready` throughout the scan, and afterwards its statistics describe the new data

#### Scenario: Structure changed
- **WHEN** a table is added to the file of a ready source and a scan runs
- **THEN** the source is `pending` until it has been introspected, then `ready` with a new schema fingerprint

#### Scenario: Changed file can't be opened
- **WHEN** the file of a ready source is replaced by one that still looks like a data file but can't be opened, and a scan runs
- **THEN** the source is in `error`, and the next scan introspects it again

#### Scenario: Changed file is no longer a data file
- **WHEN** the file of a ready source is replaced by one discovery does not accept, and a scan runs
- **THEN** the source is `missing`

#### Scenario: Refresh fails after the structure check
- **WHEN** the structure is the same but collecting the statistics fails or times out
- **THEN** the source is in `error` with its last catalog kept, the scan goes on with other sources, and the next scan introspects it again

### Requirement: Refresh order and recovery
A scan SHALL check the structure of every `ready` source to refresh before it introspects any source, and SHALL introspect `pending` sources before it refreshes `ready` ones. A refresh that did not finish SHALL be done by the next scan even when the file has not changed again.

#### Scenario: Slow refresh does not hide a schema change
- **WHEN** one scan finds a large source with new rows and another source with a new table
- **THEN** the second source is `pending` before the first one's statistics are collected

#### Scenario: Refresh interrupted
- **WHEN** the API stops after a changed source was noticed and before its refresh finished
- **THEN** the next scan checks its structure again and refreshes the source
