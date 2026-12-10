## ADDED Requirements

### Requirement: Recorded definitions export and import
The system SHALL record every definitions export with the number of models and reports in it, and SHALL NOT return the bundle unless the entry is recorded. An applied import SHALL record each folder, model and report it creates or updates with that item's usual entry marked as imported, a tags change as `report.tags`, and one `definitions.import` entry with its counts. A preview, a refused import, and an import that changes nothing SHALL record nothing.

#### Scenario: Export recorded
- **WHEN** an admin exports two models and three reports
- **THEN** a `definitions.export` entry names the admin and the counts

#### Scenario: Import recorded
- **WHEN** an import creates one report and updates one model
- **THEN** the log has a `report.create` and a `model.update` entry marked imported, and a `definitions.import` entry with the counts

#### Scenario: Preview and no-op not recorded
- **WHEN** an admin previews a bundle, then imports a bundle whose items are all unchanged
- **THEN** no audit entry is added
