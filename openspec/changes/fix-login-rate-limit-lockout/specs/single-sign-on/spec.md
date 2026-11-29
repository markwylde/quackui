# Spec Delta

## MODIFIED Requirements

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
