# user-attributes Specification

## Purpose

Lets admins record typed facts about each user, set by hand or by single sign-on claims, for row rules to refer to.

## Requirements

### Requirement: Attribute definitions
Admins SHALL be able to create, rename and delete user attributes. Each SHALL have a name of 1 to 100 characters, unique ignoring case, and a kind of text, number, date or boolean that cannot change. Only admins SHALL list or change attributes or users' values, and API tokens SHALL need the admin scopes.

#### Scenario: Create
- **WHEN** an admin creates a text attribute "Region"
- **THEN** it is listed with its kind, its source, how many users have values and which models' rules use it

#### Scenario: Duplicate name
- **WHEN** an admin creates or renames an attribute to a name in use, in another letter case
- **THEN** the response is 409 and nothing changes

#### Scenario: Non-admin
- **WHEN** an editor requests attributes or any user's values, their own included
- **THEN** the response is 403

#### Scenario: Renamed while in use
- **WHEN** an admin renames an attribute that a rule uses
- **THEN** the rule keeps working and shows the new name

### Requirement: Attribute values
A user SHALL have at most 1,000 values of each attribute, or none. Values SHALL fit the attribute's kind: text of 1 to 1,000 storable characters, real calendar dates, booleans, or whole numbers of magnitude at most 2^53−1. Duplicates SHALL count once. Admins SHALL set and remove the values of manual attributes for any user.

#### Scenario: Set values
- **WHEN** an admin sets a user's Region to "UK" and "Ireland"
- **THEN** both are stored and shown, and an empty list later removes them

#### Scenario: Wrong kind
- **WHEN** an admin sets a number attribute to "abc", 1.5 or 9007199254740993
- **THEN** the response is 400 and the values are unchanged

#### Scenario: Unstorable text
- **WHEN** a text value holds a NUL character, a lone surrogate or no characters
- **THEN** the response is 400

### Requirement: Mapped attributes
Admins SHALL be able to map an attribute to one top-level claim name, which makes single sign-on its only source, and to remove the mapping. Setting a mapped attribute's values by hand SHALL be refused with 409 `attribute_mapped`, except removing them. Any change of the mapping SHALL remove all the attribute's values.

#### Scenario: Edit a mapped value
- **WHEN** an admin sets a user's value of a mapped attribute
- **THEN** it is refused and the values are unchanged

#### Scenario: Revoke a mapped value
- **WHEN** an admin removes a user's values of a mapped attribute
- **THEN** they are gone from the user's next request until a later sign-in supplies them

#### Scenario: Mapping changed
- **WHEN** an admin maps a manual attribute, changes its claim or removes its mapping
- **THEN** every user's values of it are removed at once, after the interface confirms it

#### Scenario: Mapping unchanged
- **WHEN** an admin renames a mapped attribute, sending its present claim
- **THEN** values are kept

### Requirement: Attributes in use
Deleting an attribute that a row rule uses SHALL be refused with 409 `attribute_in_use`, naming the models and groups. Deleting an unused attribute SHALL remove its values.

#### Scenario: Used by a rule
- **WHEN** an admin deletes an attribute used by a rule, even of a model whose row security is off
- **THEN** it is refused and names the model and group

#### Scenario: Rule saved at the same time
- **WHEN** a rule using an attribute is saved while that attribute is being deleted
- **THEN** exactly one of the two succeeds

### Requirement: Attribute administration
Admins SHALL manage attributes on a File › Attributes page and a user's values in File › Users, where mapped attributes are marked and read-only. Browser commands SHALL offer the same operations to admins.

#### Scenario: Mapped value shown
- **WHEN** an admin selects a user with a mapped attribute
- **THEN** its values are shown as set by single sign-on, with a control only to remove them
