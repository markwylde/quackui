## REMOVED Requirements

### Requirement: Message bars
**Reason**: Its only message was the default-password one, which a required password change replaces.
**Migration**: See Required password change in `user-auth`.

## MODIFIED Requirements

### Requirement: Sign-in gate
The web app SHALL show the login page to anyone without a valid session and SHALL return a signed-in user to the page they originally requested. A signed-in user who requested no particular page SHALL land on File › Home. While a password change is required the change-password page SHALL show instead, at the same address.

#### Scenario: Anonymous visit
- **WHEN** a visitor without a session opens `/reports`
- **THEN** they see the login page, and after logging in they land on `/reports`

#### Scenario: Session expires while using the app
- **WHEN** an API call returns 401 during use
- **THEN** the user is sent to the login page

#### Scenario: Plain sign-in
- **WHEN** a user signs in from `/login` with no page requested
- **THEN** they land on File › Home

### Requirement: Primary navigation
After sign-in, and any required password change, the app SHALL be one desktop window. Navigation SHALL be the File view, whose menu lists Home, New, Reports, Models, Sources, Runs and Account. Users, Groups and Destinations SHALL appear only for admins, and New only for editors and admins. Every File page and document SHALL have its own address, so links, reloads and browser back and forward work. An unknown address SHALL show a not-found message.

#### Scenario: Admin navigation
- **WHEN** an admin opens File
- **THEN** the menu shows Home, New, Reports, Models, Sources, Runs, Users, Groups, Destinations and Account

#### Scenario: Viewer navigation
- **WHEN** a viewer opens File
- **THEN** the menu shows Home, Reports, Models, Sources, Runs and Account but not New, Users, Groups or Destinations, and opening `/admin/users` directly shows a not-authorised message

#### Scenario: Wide window
- **WHEN** a user opens File › Reports in a 2400px-wide window
- **THEN** the list spans the width between the File menu and the preview pane rather than a centred column
