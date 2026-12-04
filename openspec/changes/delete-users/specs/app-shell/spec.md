## ADDED Requirements

### Requirement: Deleting users screen
The File › Users preview SHALL offer Delete user, shown disabled with the reason for the admin's own account. It SHALL open a dialog that shows what the user owns and asks whether to transfer it to a chosen active editor or admin or delete it. Server rejections SHALL be shown in the dialog. After deleting, the user SHALL no longer be listed and nothing SHALL be selected.

#### Scenario: Delete user
- **WHEN** an admin selects a user, chooses Delete user, picks a recipient for their content and confirms
- **THEN** the dialog closes, the user is no longer listed and nothing is selected

#### Scenario: Own account
- **WHEN** an admin selects their own account
- **THEN** Delete user is shown disabled with the reason

#### Scenario: Rejected
- **WHEN** the server refuses a deletion because it would leave no admin with a password
- **THEN** the dialog shows the server's explanation and the user stays listed
