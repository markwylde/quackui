# report-delivery Specification

## MODIFIED Requirements

### Requirement: Recipient data protection
An email address matching a QuackUI account SHALL get result data only when that account is active and allowed to read the run's results. On a model without row security and without fields that read a protected column, other addresses, Slack and webhooks SHALL be allowed to get data. On a model with either, even with no row rules, data SHALL go only to eligible users: such an account whose current email is the delivery address and, if linked to SSO, also the email last verified by the identity provider.

#### Scenario: Matching and non-matching recipients
- **WHEN** content computed with "Country = UK" on a secured model is sent unconditionally to a user restricted to UK, a user restricted to France and an outside address
- **THEN** only the first gets files; the other two get a link only

#### Scenario: Reassigned address
- **WHEN** an SSO user's account email differs from the email their identity provider last verified, and a secured delivery targets the account email
- **THEN** no data is sent to it

#### Scenario: Account without access
- **WHEN** a delivery on an unsecured model targets a user who can no longer view the report
- **THEN** they get a link only

#### Scenario: Slack and webhook
- **WHEN** a schedule with no alert on a secured model delivers to Slack and a webhook with files and data selected
- **THEN** both receive a link only, and the delivery history says why

#### Scenario: Enabled with no rules
- **WHEN** row security is enabled with no rules and an admin's run is delivered to an outside address
- **THEN** no data is sent

#### Scenario: Rules changed after the run
- **WHEN** access changes between a run and a retry so that a recipient may no longer read the run's results
- **THEN** the retry carries no data

#### Scenario: Protected columns
- **WHEN** a full-access owner's schedule on a model with a field on a protected column delivers files to a webhook, an outside address and an account with the same column access
- **THEN** only the account gets files, and the others get a link only

### Requirement: Restricted alerts reach only eligible users
On a model with row security or with fields that read a protected column, a delivery triggered by an alert, and any notice that an alert couldn't be evaluated, SHALL be sent only to eligible users. Every other target SHALL receive nothing, and the history SHALL record why.

#### Scenario: Alert to a webhook
- **WHEN** an alert fires on a secured model whose deliveries are a webhook and an eligible user
- **THEN** only the user receives a message; the webhook receives no request
