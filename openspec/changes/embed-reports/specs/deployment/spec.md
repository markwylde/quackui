# Spec Delta

## MODIFIED Requirements

### Requirement: Framing denied by default
The Content Security Policy of the web service SHALL deny framing by every site, including its own origin, on every response that carries it. The only exception SHALL be the page of an embedding app at `/embed/<app id>`, which SHALL allow framing by exactly that app's allowed origins; no other setting SHALL open framing.

#### Scenario: Another site frames the app
- **WHEN** a page on any origin loads a QuackUI page other than an embed page in a frame
- **THEN** the browser refuses to show it because of `frame-ancestors 'none'`

#### Scenario: API response with its own policy
- **WHEN** the API answers with its own `Content-Security-Policy`
- **THEN** `frame-ancestors 'none'` is enforced as well

#### Scenario: Embed page
- **WHEN** an origin allowed by app A frames `/embed/<A>`
- **THEN** the response's policy names that origin in `frame-ancestors`, and no policy on it denies framing
