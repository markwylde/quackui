# Spec Delta

## MODIFIED Requirements

### Requirement: Primary navigation
After sign-in, and any required password change, the app SHALL be one desktop window. Navigation SHALL be the File view, whose menu lists Home, New, Reports, Models, Sources, Runs and Account. Users, Groups, Attributes, Destinations, Share links, Embedding, Audit log, Usage and Queries SHALL appear only for admins, and New only for editors and admins. Every File page and document SHALL have its own address, so links, reloads and browser back and forward work. An unknown address SHALL show a not-found message.

#### Scenario: Admin navigation
- **WHEN** an admin opens File
- **THEN** the menu shows Home, New, Reports, Models, Sources, Runs, Users, Groups, Attributes, Destinations, Share links, Embedding, Audit log, Usage, Queries and Account

#### Scenario: Viewer navigation
- **WHEN** a viewer opens File
- **THEN** the menu shows Home, Reports, Models, Sources, Runs and Account but not New, Users, Groups, Destinations, Share links, Embedding, Audit log, Usage or Queries, and opening `/admin/users`, `/admin/audit`, `/admin/usage` or `/admin/queries` directly shows a not-authorised message

#### Scenario: Wide window
- **WHEN** a user opens File › Reports in a 2400px-wide window
- **THEN** the list spans the width between the File menu and the preview pane rather than a centred column
