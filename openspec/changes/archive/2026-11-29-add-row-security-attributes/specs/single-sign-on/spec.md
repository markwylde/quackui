# Spec Delta

## ADDED Requirements

### Requirement: Attribute mapping
At each SSO sign-in or link, the user's values of every mapped attribute SHALL be replaced by those of its claim, in the same transaction. A claim SHALL be one value or a list, each convertible to the attribute's kind. An absent or empty claim SHALL remove the values. A claim that cannot be used in full SHALL remove the values and log a warning without them, and SHALL NOT stop the sign-in.

#### Scenario: Changed at the provider
- **WHEN** a user's `region` claim changes from "UK" to a list of "France" and "Spain" and they sign in again
- **THEN** their values are exactly "France" and "Spain"

#### Scenario: Claim missing
- **WHEN** a user with mapped values signs in without the claim in the ID token or UserInfo
- **THEN** the values are removed

#### Scenario: Claim only in UserInfo
- **WHEN** the ID token lacks a mapped claim and UserInfo has it
- **THEN** the UserInfo value is used

#### Scenario: ID token claim wins
- **WHEN** the ID token has a null, empty or unusable claim and UserInfo has a usable one
- **THEN** the values are removed

#### Scenario: Mapping edited during sign-in
- **WHEN** an attribute is mapped to another claim between the code exchange and the end of the sign-in
- **THEN** the value read for the earlier claim is not stored

#### Scenario: Unusable claim
- **WHEN** a claim is an object, has one item of the wrong kind, a fraction or unsafe number, an unstorable text, or over 1,000 values
- **THEN** the user signs in, the attribute has no values, and a warning names the attribute and claim

#### Scenario: Claim names
- **WHEN** an attribute is mapped to `https://example.com/region` or `constructor`
- **THEN** only a top-level claim the provider sent with exactly that name is used

#### Scenario: Email claim
- **WHEN** an attribute is mapped to `email` and the provider has not marked the address verified
- **THEN** the attribute has no values

#### Scenario: Refused sign-in
- **WHEN** a sign-in is refused
- **THEN** no values change

### Requirement: Superseded claims
A sign-in whose claims were read before another sign-in of the same identity completed, or before an admin removed them or changed a mapping, SHALL NOT overwrite the newer state. If its claims would change the values it SHALL be refused as failed, creating no session.

#### Scenario: Callbacks finish out of order
- **WHEN** a callback reads "UK", a second reads "France" and completes, and the first then completes
- **THEN** the first is refused and the values stay "France"

#### Scenario: Newer sign-in found the claim gone
- **WHEN** a user has no values, a callback reads "UK", a second reads no claim and completes, and the first then completes
- **THEN** the first is refused and the user still has no values

#### Scenario: Concurrent sign-ins that agree
- **WHEN** two concurrent first sign-ins of one person carry the same claims
- **THEN** both succeed with one account and the claimed values

#### Scenario: Revoked during a sign-in
- **WHEN** an admin removes a user's mapped values after a callback read its claims and before it completes
- **THEN** that callback does not restore them

### Requirement: Mapped values are reconciled
At startup, values of mapped attributes that did not come from the configured issuer and client id SHALL be removed, including all of them while SSO is off. Manual values SHALL be unchanged.

#### Scenario: Issuer changed
- **WHEN** the operator switches to another issuer or client id and restarts
- **THEN** mapped values are removed until each user next signs in

#### Scenario: SSO turned off
- **WHEN** the operator turns SSO off and restarts
- **THEN** mapped values are removed and manual values stay
