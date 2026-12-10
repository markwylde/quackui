# Spec Delta

## ADDED Requirements

### Requirement: Recorded questions
The system SHALL record, under Edits, each question asked with Ask your data once the provider has been called, naming the asker, any API token and the model, with the outcome (`answered`, `unanswerable`, `invalid`, `failed` or `cancelled`) and attempt count. Only `answered` SHALL be a success. Entries SHALL NOT hold the question, plan or answer; questions refused before the provider is called SHALL NOT be recorded.

#### Scenario: Answered question
- **WHEN** an editor asks a question of Sales and gets a report on the second attempt
- **THEN** a successful entry names the editor and Sales with outcome `answered` and 2 attempts, and does not contain the question

#### Scenario: Unanswerable or invalid
- **WHEN** the provider says a question can't be answered, or three plans fail validation
- **THEN** a failed entry records the outcome `unanswerable` or `invalid`

#### Scenario: Provider failure
- **WHEN** the provider times out
- **THEN** a failed entry records the outcome `failed`

#### Scenario: Cancelled
- **WHEN** the asker cancels after the provider was called
- **THEN** a failed entry records the outcome `cancelled`

#### Scenario: Refused before the provider
- **WHEN** a question is refused with 400, 403, 404, 409, 429 or 503
- **THEN** no entry is recorded
