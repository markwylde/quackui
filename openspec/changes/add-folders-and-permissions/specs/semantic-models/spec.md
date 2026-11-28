# Spec Delta

## MODIFIED Requirements

### Requirement: Model access by role
Users SHALL list and read (any version's definition and field tree) only models they have use of; admins SHALL have use of all. Other model ids SHALL answer 404. Only admins SHALL be able to create, edit, rename, delete or grant use of models. The reports listed for a model SHALL be only those the caller can view. Deleting a model SHALL also delete its versions. Deleting a model that reports use SHALL be refused with 409 `model_in_use`, stating how many reports use it.

#### Scenario: Editor reads a model
- **WHEN** an editor with use of a model opens it
- **THEN** they see its field tree and versions but no Edit or Delete actions, and edit requests return 403

#### Scenario: Editor without use
- **WHEN** an editor without use requests a model
- **THEN** the API answers 404

#### Scenario: Model used by reports
- **WHEN** an admin deletes a model that two reports use
- **THEN** the API answers 409 `model_in_use` saying 2 reports use it, and the model and reports are unchanged
