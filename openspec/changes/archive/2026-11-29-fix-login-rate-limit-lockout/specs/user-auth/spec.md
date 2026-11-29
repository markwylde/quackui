# Spec Delta

## MODIFIED Requirements

### Requirement: Login rate limiting
The system SHALL limit failed login attempts per normalised (lower-cased, trimmed) email and per client IP, rejecting further attempts with HTTP 429 until the window passes. An attempt answered with 429 SHALL NOT count towards either limit. The client IP SHALL be taken from the forwarding header set by QuackUI's own web proxy, never from a client-supplied value, except as reported by a configured trusted proxy.

#### Scenario: Repeated failures for one email
- **WHEN** 10 failed logins for the same email occur within 15 minutes
- **THEN** further attempts for that email return 429 until the window passes

#### Scenario: Repeated failures from one IP
- **WHEN** 50 failed logins from the same client IP occur within 15 minutes across different emails
- **THEN** further attempts from that IP return 429 until the window passes

#### Scenario: Retrying while limited
- **GIVEN** an email has reached its limit
- **WHEN** attempts for it continue to be rejected with 429 until the original failures are more than 15 minutes old
- **THEN** the next login with the right password succeeds, if its client IP is not limited

#### Scenario: Rejected for one limit
- **WHEN** an attempt is rejected because its email or its client IP is limited
- **THEN** it does not count towards the other limit either

#### Scenario: Oldest failure expires
- **WHEN** only the oldest of the failures that limited an email leaves the window
- **THEN** one more attempt is checked before the email is limited again

#### Scenario: Concurrent attempts
- **WHEN** more than 10 wrong passwords for one email are submitted at the same time
- **THEN** at most 10 of them are checked and the rest return 429

#### Scenario: Spoofed forwarding header
- **WHEN** a client sends its own `X-Forwarded-For` header through the web proxy
- **THEN** the rate limiter uses the address the proxy observed, not the client-supplied value
