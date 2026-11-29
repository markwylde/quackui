# Spec Delta

## ADDED Requirements

### Requirement: Security headers on the public entry point
The web service SHALL send `Content-Security-Policy`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin` on every response it produces or proxies, including assets and errors. Where the API set one of these headers itself, its value SHALL be kept. Requests the HTTP server rejects before handling them are not covered.

#### Scenario: Page and asset
- **WHEN** a browser requests a page, a client-side route or a built asset
- **THEN** the response carries all three headers

#### Scenario: Error
- **WHEN** the web service itself answers a request with 404, 405, 500, 502 or 503
- **THEN** the response carries all three headers

#### Scenario: API response without its own policy
- **WHEN** the API answers a proxied request without these headers
- **THEN** the response reaches the browser with all three
- **AND** its status, body, cookies and `Location` are unchanged

#### Scenario: API response with its own policy
- **WHEN** the API answers with its own `Content-Security-Policy`, as it does for report images
- **THEN** that policy still applies, and the missing headers are added

### Requirement: Framing denied by default
The Content Security Policy of the web service SHALL deny framing by every site, including its own origin, on every response that carries it, and no setting SHALL turn this off.

#### Scenario: Another site frames the app
- **WHEN** a page on any origin loads a QuackUI page in a frame
- **THEN** the browser refuses to show it because of `frame-ancestors 'none'`

#### Scenario: API response with its own policy
- **WHEN** the API answers with its own `Content-Security-Policy`
- **THEN** `frame-ancestors 'none'` is enforced as well

### Requirement: Restricted content sources
The Content Security Policy SHALL load scripts, fonts and data only from QuackUI's own origin, with no inline script and no `eval`, and SHALL forbid child frames, plugins, `<base>` and forms that submit elsewhere. Ordinary links and redirects to other sites SHALL still work. Images and fonts MAY also come from `data:` URLs, and styles MAY be inline.

#### Scenario: Injected script
- **WHEN** a page contains an inline script or a script from another origin
- **THEN** the browser does not run it

#### Scenario: App under the policy
- **WHEN** a user signs in, opens a report with charts, uses a dark theme and prints or exports
- **THEN** everything works and the browser reports no policy violation
