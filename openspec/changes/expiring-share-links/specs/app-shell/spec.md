# Spec Delta

## MODIFIED Requirements

### Requirement: Sign-in gate
Except on the share page and on the forgotten-password and reset pages, which SHALL open whatever the session, the web app SHALL show the login page to anyone without a valid session and SHALL return a signed-in user to the page they originally requested. A signed-in user who requested no particular page SHALL land on File › Home. While a password change is required the change-password page SHALL show instead, at the same address, except on the share page.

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

### Requirement: Primary navigation
After sign-in, and any required password change, the app SHALL be one desktop window. Navigation SHALL be the File view, whose menu lists Home, New, Reports, Models, Sources, Runs and Account. Users, Groups, Destinations, Share links and Audit log SHALL appear only for admins, and New only for editors and admins. Every File page and document SHALL have its own address, so links, reloads and browser back and forward work. An unknown address SHALL show a not-found message.

#### Scenario: Admin navigation
- **WHEN** an admin opens File
- **THEN** the menu shows Home, New, Reports, Models, Sources, Runs, Users, Groups, Attributes, Destinations, Share links, Audit log and Account

#### Scenario: Viewer navigation
- **WHEN** a viewer opens File
- **THEN** the menu shows Home, Reports, Models, Sources, Runs and Account but not New, Users, Groups, Destinations, Share links or Audit log, and opening `/admin/users` or `/admin/audit` directly shows a not-authorised message

#### Scenario: Wide window
- **WHEN** a user opens File › Reports in a 2400px-wide window
- **THEN** the list spans the width between the File menu and the preview pane rather than a centred column

## ADDED Requirements

### Requirement: Share page
The address of a share link SHALL open a page of its own without sign-in, outside the desktop window, whether or not someone is signed in. It SHALL show the report, a password form, or why it can't be shown, and follow the theme except for the report, which is drawn in light colours. It SHALL offer no navigation into QuackUI and no browser commands.

#### Scenario: Not signed in
- **WHEN** someone without a session opens a share link
- **THEN** the report shows and the sign-in page doesn't

#### Scenario: Password change required
- **WHEN** someone whose session must change its password opens a share link
- **THEN** the report shows

#### Scenario: Link doesn't work
- **WHEN** the link is unknown, expired or revoked
- **THEN** the page says the link doesn't work or has expired, and asks to contact whoever sent it

#### Scenario: Too many views
- **WHEN** the API answers 429 or 503
- **THEN** the page says to try again later and offers a Try again action

### Requirement: Share links page
Admins SHALL have File › Share links with the on/off setting and all links: report, name, group, creator, expiry, last view, password and whether each works. Selecting a link SHALL offer revoke. Turning the setting on or off SHALL ask for confirmation that says what changes. Other users SHALL NOT see the page.

#### Scenario: Turn on
- **WHEN** an admin turns share links on and confirms
- **THEN** editors can create links

#### Scenario: Non-admin
- **WHEN** an editor opens the page's address
- **THEN** a not-authorised message shows
