# Data Sources Delta

## ADDED Requirements

### Requirement: Draft a model after an interactive upload

After an admin uploads a data file (DuckDB, Parquet, CSV or TSV) from Sources, the active upload workflow SHALL wait for its catalog and open one unsaved inferred draft. Leaving Sources or starting another upload SHALL end the earlier upload's automatic draft opening. Once registration commits, the source SHALL remain registered and available as a starting point for a later draft.

#### Scenario: Review the upload

- **WHEN** an admin uploads a valid DuckDB file and its source becomes ready while they remain in Sources
- **THEN** QuackUI opens an unsaved model review with the upload already selected and a name suggested from the file
- **AND** a saved model appears only after the admin saves it

#### Scenario: Catalog or inference error

- **WHEN** introspection or model inference fails after upload
- **THEN** Sources shows the failure and offers a scan retry for a catalog error or a draft retry for a ready source

#### Scenario: Transfer interrupted before registration

- **WHEN** leaving or reloading Sources interrupts a partial transfer before registration
- **THEN** the partial file is cleaned up, no source or draft appears, and the admin can upload the file again

#### Scenario: Admin leaves after registration

- **WHEN** the admin leaves Sources or reloads after registration but before the draft opens, including before receiving the registration response
- **THEN** the registered source remains available for scanning or retry and QuackUI leaves the admin in their current document
- **AND** returning to Sources does not resume automatic opening, and the admin can start a draft from the source when ready

#### Scenario: Filtering and repeated readiness updates

- **WHEN** a source becomes ready while hidden by a filter, or polling reports that it is ready more than once
- **THEN** the active upload still opens the inferred draft exactly once

#### Scenario: An admin starts another upload

- **WHEN** the admin starts a second upload before the first opens a draft
- **THEN** each completed registration remains available and only the second upload remains eligible to open a draft automatically

### Requirement: Retry cataloging a registered upload

If requesting a source scan fails after an upload is registered, QuackUI SHALL return the registered source and report the scan failure separately. The recovery action SHALL retry scanning the existing source and SHALL NOT require a second upload.

#### Scenario: Scan request fails after commit

- **WHEN** the upload is registered but a scan cannot be queued
- **THEN** the admin can retry scanning from Sources and sees only the original uploaded source

### Requirement: Refresh outdated catalog evidence

The scanner SHALL re-introspect sources with an outdated catalog evidence format even when their files are unchanged. The upgrade SHALL use read-only introspection and the normal source status and retry flow for the affected sources. Updating evidence alone SHALL NOT change the schema fingerprint.

#### Scenario: An unchanged source has outdated hierarchy evidence

- **WHEN** a source is ready but its catalog predates the current hierarchy evidence format and a scan runs
- **THEN** the scanner collects the missing evidence and the source becomes ready with its original schema fingerprint

#### Scenario: Evidence collection fails

- **WHEN** re-introspection for outdated evidence fails
- **THEN** the affected source shows the failure and the admin can retry through the source scan flow
- **AND** re-inference reports the unavailable source and preserves the model draft
