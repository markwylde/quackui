## MODIFIED Requirements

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
