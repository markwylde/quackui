## MODIFIED Requirements

### Requirement: Account changes end tokens
Disabling a user, an admin resetting their password or a reset by emailed link SHALL revoke all their tokens, including one whose creation was in progress, even if it is done by an earlier version that has no tokens. Re-enabling SHALL NOT restore them. A user changing their own password SHALL keep them.

#### Scenario: Disabled and re-enabled
- **WHEN** a user is disabled and enabled again
- **THEN** their earlier tokens answer 401

#### Scenario: Own password change
- **WHEN** a user changes their own password
- **THEN** their tokens still work

#### Scenario: Reset during creation
- **WHEN** an admin resets a password while that user's token is being created
- **THEN** the creation fails with 401 or the new token answers 401

#### Scenario: Rolled back and upgraded
- **WHEN** a version without tokens resets a user's password and QuackUI is upgraded again
- **THEN** that user's earlier tokens answer 401

#### Scenario: Reset by link
- **WHEN** a user resets their password by link, also while a token of theirs is being created
- **THEN** their earlier tokens and that one answer 401
