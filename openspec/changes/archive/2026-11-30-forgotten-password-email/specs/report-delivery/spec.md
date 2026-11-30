## ADDED Requirements

### Requirement: Account email destination
Admins SHALL be able to choose at most one email destination to send account email, such as password reset links, and to stop using it. Choosing another SHALL replace it. The choice SHALL NOT change or cancel deliveries, and only admins SHALL see or make it. Editing the destination SHALL keep the choice; disabling or deleting it SHALL stop account email.

#### Scenario: Choose
- **WHEN** an admin chooses an email destination for account email while another is chosen
- **THEN** only the new one is chosen, and pending deliveries of both are unaffected

#### Scenario: Chosen at once
- **WHEN** two admins choose different destinations at the same time
- **THEN** exactly one is chosen

#### Scenario: Not email
- **WHEN** an admin chooses a Slack or webhook destination
- **THEN** the request is refused

#### Scenario: Edited
- **WHEN** an admin edits the chosen destination
- **THEN** it is still chosen

#### Scenario: Disabled
- **WHEN** the chosen destination is disabled
- **THEN** account email stops until it is enabled again

#### Scenario: Editor
- **WHEN** an editor lists destinations
- **THEN** they can't see which one sends account email
