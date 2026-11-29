# Spec Delta

## MODIFIED Requirements

### Requirement: Recorded permission changes
The system SHALL record creating users, changing their role or disabled state, resetting their password, creating and revoking API tokens, creating, renaming and deleting groups, adding and removing members, and changes to folder grants, model grants, row security, row rules, user attributes and their values. Each entry SHALL say what changed, from and to. A request that changes nothing SHALL record nothing.

#### Scenario: Role change
- **WHEN** an admin changes a user from viewer to editor
- **THEN** an entry names the admin, the user, and the role from viewer to editor

#### Scenario: Grant change
- **WHEN** an admin replaces a folder's grants
- **THEN** an entry lists the groups and levels before and after

#### Scenario: Same grants saved
- **WHEN** an admin saves the grants a folder already has
- **THEN** no entry is recorded

#### Scenario: API token
- **WHEN** a user creates an API token, changes a group with it and an admin revokes it
- **THEN** entries record the creation with its scopes, the change by the user with that token named, and the revocation by the admin, and none holds the token

#### Scenario: Group deleted
- **WHEN** a group with members, grants and row rules is deleted
- **THEN** one entry records how many of each went with it

#### Scenario: Membership from single sign-on
- **WHEN** a single sign-on sign-in, or a start-up reconciliation, adds or removes a group membership
- **THEN** an entry records the change with the system as actor

#### Scenario: Rules moved by a model save
- **WHEN** saving a model rebinds row rules to other columns or drops open tables
- **THEN** Access entries record each rule's group and columns before and after, and the open tables before and after

#### Scenario: Many grants
- **WHEN** one of a folder's 60 grants is changed
- **THEN** the entry shows that grant before and after

#### Scenario: Overlap acknowledged
- **WHEN** an admin's save acknowledges that another model reads the same tables, even if nothing else changed
- **THEN** an entry names the other model

#### Scenario: Attribute value set
- **WHEN** an admin changes a user's values of an attribute
- **THEN** an entry names the user, the attribute and up to 20 values before and after, with their number

#### Scenario: Attribute values from single sign-on
- **WHEN** a single sign-on sign-in changes a user's values
- **THEN** an entry records the change with the system as actor, and a sign-in that changes none records none

#### Scenario: Mapping changed
- **WHEN** an admin changes an attribute's claim
- **THEN** an entry records the claim before and after and how many users' values were removed
