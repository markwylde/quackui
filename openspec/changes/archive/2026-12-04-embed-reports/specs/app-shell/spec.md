# Spec Delta

## MODIFIED Requirements

### Requirement: Sign-in gate
Except on the share page, the embed page and the forgotten-password and reset pages, which SHALL open whatever the session, the web app SHALL show the login page to anyone without a valid session and SHALL return a signed-in user to the page they originally requested. A signed-in user who requested no particular page SHALL land on File › Home. While a password change is required the change-password page SHALL show instead, at the same address, except on the share page and the embed page.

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

#### Scenario: Embed page
- **WHEN** someone without a session opens `/embed/<app id>` with a valid token
- **THEN** the embedded report shows and the sign-in page doesn't

### Requirement: Primary navigation
After sign-in, and any required password change, the app SHALL be one desktop window. Navigation SHALL be the File view, whose menu lists Home, New, Reports, Models, Sources, Runs and Account. Users, Groups, Attributes, Destinations, Share links, Embedding and Audit log SHALL appear only for admins, and New only for editors and admins. Every File page and document SHALL have its own address, so links, reloads and browser back and forward work. An unknown address SHALL show a not-found message.

#### Scenario: Admin navigation
- **WHEN** an admin opens File
- **THEN** the menu shows Home, New, Reports, Models, Sources, Runs, Users, Groups, Attributes, Destinations, Share links, Embedding, Audit log and Account

#### Scenario: Viewer navigation
- **WHEN** a viewer opens File
- **THEN** the menu shows Home, Reports, Models, Sources, Runs and Account but not New, Users, Groups, Destinations, Share links, Embedding or Audit log, and opening `/admin/users` or `/admin/audit` directly shows a not-authorised message

#### Scenario: Wide window
- **WHEN** a user opens File › Reports in a 2400px-wide window
- **THEN** the list spans the width between the File menu and the preview pane rather than a centred column
