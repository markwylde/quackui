# single-sign-on Specification

## Purpose

Lets users sign in through their organisation's OpenID Connect provider, which creates and links their accounts and sets their mapped group memberships.

## Requirements

### Requirement: Provider configuration
SSO SHALL be enabled when the issuer, client id and client secret are set, for exactly one provider, and SHALL also need `QUACKUI_PUBLIC_URL`. The API SHALL refuse to start, naming the problem, on partial or invalid settings, or when password sign-in is limited while SSO is off. An unreachable provider SHALL NOT stop startup or password sign-in. The issuer and its advertised endpoints SHALL use HTTPS, except in explicit test configuration. The client secret SHALL never be logged or returned.

#### Scenario: Not configured
- **WHEN** no OIDC settings are present
- **THEN** the login page and authentication behave as without SSO

#### Scenario: Partial settings
- **WHEN** an issuer is set without a client secret
- **THEN** startup fails naming the missing setting

#### Scenario: Insecure endpoint
- **WHEN** discovery from an HTTPS issuer names a plain HTTP token or key endpoint
- **THEN** SSO is refused as misconfigured and nothing is sent to that endpoint

#### Scenario: Provider down
- **WHEN** the provider is unreachable and a user chooses SSO
- **THEN** the login page says SSO is unavailable, and permitted password sign-ins work

### Requirement: Sign-in flow
With SSO enabled, the login page SHALL offer a single sign-on button with a configurable label. SSO SHALL use the authorization code flow with PKCE, with single-use state and nonce bound to the starting browser and expiring after 10 minutes. A session SHALL be created only after the response and the ID token's signature, issuer, audience, expiry and nonce are validated. The user SHALL then return to the QuackUI page first requested, never to another origin.

#### Scenario: Success with a deep link
- **WHEN** a signed-out user opens a report URL and signs in through SSO
- **THEN** they arrive at that report

#### Scenario: Forged or replayed callback
- **WHEN** a callback has an unknown, expired, reused or other browser's state
- **THEN** no session is created and the login page says sign-in failed

#### Scenario: External return address
- **WHEN** sign-in is started with a return address on another origin
- **THEN** the user lands on File › Home

### Requirement: Sign-in limits and session replacement
Starting sign-in or linking SHALL be limited to 30 attempts per client IP in 15 minutes, then answer 429. An attempt answered with 429 SHALL NOT count towards the limit. A successful sign-in SHALL replace, and delete, any session the browser already held.

#### Scenario: Shared browser
- **WHEN** a browser signed in as one user completes SSO sign-in as another
- **THEN** the first session no longer works

#### Scenario: Too many starts
- **WHEN** one IP starts a 31st sign-in within 15 minutes
- **THEN** the response is 429 and neither a pending sign-in nor an attempt is stored

#### Scenario: Retrying while limited
- **GIVEN** an IP has reached the limit
- **WHEN** its starts continue to be answered with 429 until the first 30 are more than 15 minutes old
- **THEN** its next start is accepted

#### Scenario: Starts and links share the limit
- **WHEN** an IP's starts and link attempts together reach 30 within 15 minutes
- **THEN** its further starts and links are answered with 429 and don't count

### Requirement: Identity requirements
Every SSO sign-in SHALL need a subject. An email and its verified mark SHALL be taken together from one source, never combined from two. Linking by email or creating an account SHALL need a verified email. When allowed domains are configured, every sign-in and link SHALL need a verified email whose domain exactly matches one of them, ignoring case. A refusal SHALL NOT reveal whether a local account exists, its role or whether it is disabled.

#### Scenario: Unverified email
- **WHEN** a new identity arrives with `email_verified` false or absent
- **THEN** no account is created or linked

#### Scenario: Split claims
- **WHEN** the ID token carries an email without a verified mark and UserInfo returns a different email marked verified
- **THEN** only the UserInfo pair is used, and the ID token's email is never treated as verified

#### Scenario: Domain not allowed
- **WHEN** the allowed domain is `example.com` and the email is at `sub.example.com`
- **THEN** sign-in is refused

#### Scenario: Same refusal
- **WHEN** sign-ins are refused because an account is disabled, is an unlinked admin, or is linked to another subject
- **THEN** all show the same error code and message

### Requirement: Account linking and provisioning
A linked issuer and subject SHALL sign in to its account even if the email changed. Otherwise a verified email matching a non-admin account, ignoring case, SHALL link it, keeping its role and content; if it is already linked to another subject of this issuer, sign-in SHALL be refused. A match on an admin account SHALL be refused. With no match, an active **viewer** SHALL be created, with no password and the provider's name or else the email. Disabled accounts SHALL NOT sign in.

#### Scenario: First sign-in
- **WHEN** a new person with a verified, permitted email signs in
- **THEN** a viewer account is created, and signing in again reuses it

#### Scenario: Link an existing editor
- **WHEN** an existing editor first uses SSO with the same verified email
- **THEN** they enter their account, still an editor, with their reports

#### Scenario: Unlinked admin
- **WHEN** an unlinked identity presents the verified email of an admin account, including the bootstrap admin
- **THEN** sign-in is refused, no link or account is created, and the refusal says existing users can sign in with a password and link single sign-on from Account

#### Scenario: Provider changed
- **WHEN** the issuer setting changes and an admin who linked at the old issuer signs in at the new one with the same email
- **THEN** sign-in is refused until the admin links it while signed in

#### Scenario: Reassigned email
- **WHEN** a different subject presents the email of an already linked account
- **THEN** sign-in is refused and the link is unchanged

#### Scenario: Disabled
- **WHEN** a disabled user completes sign-in at the provider
- **THEN** no session is created

### Requirement: Linking from an account
A signed-in user SHALL be able to link single sign-on from their Account page after re-entering their password, unless they must first change it. Linking SHALL complete only for the session that started it, and SHALL bind the identity the provider then authenticates to that account, whether or not the emails match. It SHALL be refused if that identity belongs to another account, or the account already has a different identity at this issuer.

#### Scenario: Admin links
- **WHEN** an admin signed in with a password links their provider identity
- **THEN** later SSO sign-ins with that identity enter the admin account

#### Scenario: Another session completes it
- **WHEN** a link flow's callback arrives without the session that started it
- **THEN** nothing is linked

#### Scenario: Password change required
- **WHEN** a user who must change their password changes it and then links their provider identity
- **THEN** starting or completing a link is refused before the change and works after it

### Requirement: Last verified email
Each SSO sign-in or link SHALL record, with the account's identity, the email the provider marked verified and when, replacing the previous one, and SHALL clear it when the provider supplies no verified email. It SHALL be kept apart from the account's own email, which SSO SHALL NOT change.

#### Scenario: Address changes at the provider
- **WHEN** a linked user signs in with a new verified email
- **THEN** the new address is recorded as verified, and the account's email is unchanged

### Requirement: Group mapping
An operator SHALL be able to configure a claim name and a map from claim values to existing QuackUI groups other than Everyone. At each SSO sign-in the user's membership of every mapped group SHALL be made to match the claim. A missing or unusable claim SHALL remove mapped memberships and log a warning. A map entry naming no usable group SHALL be ignored and logged. Claims SHALL NOT change roles.

#### Scenario: Added and removed
- **WHEN** a user's claim now maps to Finance and no longer to Sales
- **THEN** after sign-in they are in Finance, not Sales, and keep manually assigned unmapped groups

#### Scenario: Managed group in the UI
- **WHEN** an admin views a mapped group
- **THEN** it is marked as managed by SSO, with a warning that sign-in overwrites manual changes

### Requirement: Managed memberships are reconciled
QuackUI SHALL remember which memberships SSO manages, independently of group names. While SSO is configured, a managed membership of a group that the map no longer names SHALL be removed at startup, without waiting for its user to sign in. Memberships SSO never managed in unmapped groups SHALL be unchanged.

#### Scenario: Mapping removed
- **WHEN** the operator removes the Finance mapping and restarts
- **THEN** memberships SSO had given or confirmed in Finance are removed, and access that depended on them ends

#### Scenario: Group renamed
- **WHEN** a mapped group is renamed so the map no longer names it, and the API restarts
- **THEN** its managed memberships are removed and a warning names the unresolved map entry

### Requirement: SSO sessions
A session created by SSO SHALL follow the cookie session rules and SHALL also end after a configurable maximum age (default 24 hours) regardless of activity. SSO sessions SHALL end when SSO is turned off or the configured issuer changes. Signing out SHALL end the QuackUI session only.

#### Scenario: Issuer changed
- **WHEN** the operator switches to another issuer
- **THEN** sessions created through the old issuer answer 401

#### Scenario: Maximum age
- **WHEN** an active SSO session passes the maximum age
- **THEN** the next request answers 401, and signing in again applies current claims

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
