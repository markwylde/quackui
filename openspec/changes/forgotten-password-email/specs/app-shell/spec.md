## ADDED Requirements

### Requirement: Forgotten password pages
When reset is offered, the sign-in page SHALL link to a page that asks for an email address and, once submitted, shows the same message whether or not an account exists. A reset link SHALL open a page asking for a new password and its confirmation, which says that the user will be signed out everywhere and their API tokens will stop working, and removes the token from the address bar. After a reset the sign-in page SHALL say the password was changed. A refused link SHALL be explained, with a way to request another while reset is offered. Both pages SHALL work without a session and in light and dark themes.

#### Scenario: Request a link
- **WHEN** a visitor chooses Forgot password? and submits an address
- **THEN** they are told that a link was sent if the address belongs to an account that can be reset

#### Scenario: Not offered
- **WHEN** reset is not available
- **THEN** the sign-in page has no Forgot password? link

#### Scenario: Reset
- **WHEN** a user opens a valid link and submits matching new passwords
- **THEN** they see the sign-in page with a notice that the password was changed

#### Scenario: Bad link
- **WHEN** the link is used, expired or has no token
- **THEN** the page says so and links to requesting another, or only to sign-in when reset is not offered

#### Scenario: Passwords differ
- **WHEN** the confirmation differs from the new password
- **THEN** the form says so and sends nothing

## MODIFIED Requirements

### Requirement: Sign-in gate
Except on the forgotten-password and reset pages, which SHALL open whatever the session, the web app SHALL show the login page to anyone without a valid session and SHALL return a signed-in user to the page they originally requested. A signed-in user who requested no particular page SHALL land on File › Home. While a password change is required the change-password page SHALL show instead, at the same address.

#### Scenario: Anonymous visit
- **WHEN** a visitor without a session opens `/reports`
- **THEN** they see the login page, and after logging in they land on `/reports`

#### Scenario: Session expires while using the app
- **WHEN** an API call returns 401 during use
- **THEN** the user is sent to the login page

#### Scenario: Plain sign-in
- **WHEN** a user signs in from `/login` with no page requested
- **THEN** they land on File › Home

#### Scenario: Reset pages
- **WHEN** a visitor, a signed-in user or one who must change their password opens the forgotten-password or reset page
- **THEN** that page shows
