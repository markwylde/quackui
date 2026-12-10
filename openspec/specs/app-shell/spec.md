# app-shell Specification

## Purpose
Defines the authenticated web application frame — sign-in flow, navigation and account pages — that every later QuackUI feature plugs into.

## Requirements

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
After sign-in, and any required password change, the app SHALL be one desktop window. Navigation SHALL be the File view, whose menu lists Home, New, Reports, Models, Sources, Runs and Account. Users, Groups, Attributes, Destinations, Share links, Embedding, Audit log, Usage, Queries and Definitions SHALL appear only for admins, and New only for editors and admins. Every File page and document SHALL have its own address, so links, reloads and browser back and forward work. An unknown address SHALL show a not-found message.

#### Scenario: Admin navigation
- **WHEN** an admin opens File
- **THEN** the menu shows Home, New, Reports, Models, Sources, Runs, Users, Groups, Attributes, Destinations, Share links, Embedding, Audit log, Usage, Queries, Definitions and Account

#### Scenario: Viewer navigation
- **WHEN** a viewer opens File
- **THEN** the menu shows Home, Reports, Models, Sources, Runs and Account but not New, Users, Groups, Destinations, Share links, Embedding, Audit log, Usage, Queries or Definitions, and opening `/admin/users`, `/admin/audit`, `/admin/usage`, `/admin/queries` or `/admin/definitions` directly shows a not-authorised message

#### Scenario: Wide window
- **WHEN** a user opens File › Reports in a 2400px-wide window
- **THEN** the list spans the width between the File menu and the preview pane rather than a centred column

### Requirement: Account menu
The title bar SHALL show the signed-in user's name and role. Clicking them SHALL open File › Account, which offers change password, API tokens, log out and a theme choice of Light, Dark or System. System, the default, SHALL follow the operating system. The choice SHALL be remembered on the device and applied before the page first paints. Log out SHALL also be in the File menu.

#### Scenario: Log out
- **WHEN** a user chooses Sign out
- **THEN** their session ends and they see the login page

#### Scenario: Change password form
- **WHEN** a user submits the change-password form with a wrong current password
- **THEN** the form shows an inline error and the password is unchanged

#### Scenario: Dark theme
- **WHEN** a user chooses Dark in Account and reloads
- **THEN** every screen, including the sign-in page, the ribbon and the docked panes, uses the dark palette without first flashing light

### Requirement: User administration screen
Admins SHALL have File › Users, which lists users (name, email, role, status, date added; the API records no sign-in time). Selecting a user SHALL show a preview with actions to change role, disable or enable, and reset password, and the user's API tokens with an action to revoke each. Disabling a user who has tokens SHALL ask first. Add user SHALL open a dialog. Server rejections (duplicate email, last admin) SHALL be shown inline, and actions the server would refuse for the last active admin SHALL be shown disabled with the reason.

#### Scenario: Last admin error shown
- **WHEN** the only admin tries to demote themselves in File › Users
- **THEN** the screen shows the server's explanation and the user's role is unchanged

#### Scenario: Add user
- **WHEN** an admin chooses Add user, fills in name, email, role Editor and an initial password, and confirms
- **THEN** the dialog closes and the new user is listed and selected

### Requirement: Sample data status
While sample data is generating or has failed, the app SHALL show its status to signed-in users. File › Home SHALL show that samples are being prepared and, for a failure, the reason. The title bar SHALL show a small non-blocking indicator while samples are generating.

#### Scenario: Generating
- **WHEN** a user signs in while samples are generating
- **THEN** the app shows a non-blocking "Preparing sample data" indicator that disappears once ready

#### Scenario: Failed
- **WHEN** sample generation has failed
- **THEN** File › Home says the sample data failed and why

### Requirement: Desktop window
The signed-in app SHALL show a dark title bar, a content area and a status bar. The title bar has the logo (which opens File › Home), search, and the user's name and role. In the workspace, the title bar SHALL also show quick Save, Undo and Redo while the active document is in Editing.

#### Scenario: Title bar in Editing
- **WHEN** an editor opens a report in Editing
- **THEN** the title bar shows Save, Undo and Redo, and they act on that report

### Requirement: File view
The File view SHALL replace the window's content with the File menu and the chosen page, while open documents stay open. While any document is open, every File page SHALL offer "Back to <active document>", and Escape SHALL do the same.

#### Scenario: Back to the document
- **WHEN** a user with Sales overview open chooses File, then Runs, then presses Escape
- **THEN** Sales overview is shown again with any unsaved edits still there

### Requirement: File list pages
File › Reports, Models, Sources, Runs and Users SHALL each show a filterable list and a preview pane for the selected row, with that item's main actions in the preview. Opening a row (double-click, Enter or Open) SHALL open it as a document, except users, which have no document.

#### Scenario: Preview a report
- **WHEN** a user selects Sales overview in File › Reports
- **THEN** the preview shows its model, last save, blocks, prompts, schedules and recent runs, with Open, Run now and, for editors, Edit, Duplicate and Delete

### Requirement: Home
File › Home SHALL show:
- start actions for the user's role (New report, and Ask your data when asking is available; for admins also New model and Add a data file);
- recently opened documents, with Reopen last session;
- the user's favourite reports, as Favourites on Home describes;
- a Needs attention list of models that need review and sources that are missing or in error;
- recent runs.

#### Scenario: Reopen last session
- **WHEN** a user signs out with three documents open, signs in again and chooses Reopen last session
- **THEN** the same three documents open as tabs and the one that was active is shown

#### Scenario: Needs attention
- **WHEN** a model is `needs_review`
- **THEN** File › Home lists it under Needs attention and choosing it opens File › Models with it selected

#### Scenario: Ask your data start action
- **WHEN** an editor opens File › Home on a server with an AI provider configured
- **THEN** an Ask your data start action is shown and choosing it opens File › New with the question box focused

#### Scenario: No provider
- **WHEN** an editor opens File › Home on a server with no AI provider configured
- **THEN** no Ask your data start action is shown

#### Scenario: Viewer
- **WHEN** a viewer opens File › Home on a server with an AI provider configured
- **THEN** no Ask your data start action is shown

### Requirement: Document tabs
Reports, models, model drafts, sources and runs SHALL open as document tabs in the workspace. Opening an item that is already open SHALL switch to its tab. Tabs SHALL be closable, reorderable, splittable side by side and maximisable. A tab with unsaved changes SHALL show a marker. The open tabs and their order SHALL be remembered per user on the device.

#### Scenario: Switching keeps edits
- **WHEN** an editor changes Sales overview in Editing, switches to the Retail model tab, then back
- **THEN** the change is still there, unsaved, and nothing asked to save

#### Scenario: Split
- **WHEN** a user drags the Run tab to the right edge of the document area
- **THEN** the run and the report are shown side by side

### Requirement: Docked panes
The workspace SHALL have docked panes that follow the active document: a left pane for what you drag from (Fields, Outline), a right pane for Properties of the selection, and a bottom pane for lists about the document (History, Schedules, Log). These are the default positions. Desktop users SHALL be able to move individual tool tabs between the three regions by dragging or using the pane header menu. A moved tab SHALL join the destination tab strip and become active. Dragging a tab to a workspace edge SHALL create a new Dockview group there, including when that edge has no sidebar. The shell SHALL remember the desktop layout per user, and initial sidebar sizes SHALL reserve at least half the workspace width for documents. Switching documents SHALL preserve the chosen region sizes. Panes SHALL share one tab-header style. They SHALL be resizable, closable, re-openable from the View tab, and remembered per user on the device. A pane with nothing for the active document SHALL be hidden.

#### Scenario: Panes follow the document
- **WHEN** a user switches from a report in Editing to a run tab
- **THEN** the left pane is hidden, the right pane shows the run's SQL, and the bottom pane shows the run's Log

#### Scenario: Hide and restore a pane
- **WHEN** an editor turns off Properties on the View tab and later turns it back on
- **THEN** the pane disappears and comes back at its previous size

### Requirement: Ribbon
The workspace SHALL show a ribbon with a File button and clickable tabs. The tabs for each document SHALL be:
- report in Editing: Home, Insert, Layout and View;
- report in Reading: Home and View;
- other documents: Home and View.

Commands SHALL occupy a single horizontally scrollable row with consistent icon and label sizing. Groups SHALL have accessible labels. Commands that can't apply SHALL be shown disabled with the reason as a tooltip. Commands SHALL be reachable by keyboard.

#### Scenario: Insert while editing
- **WHEN** an editor opens the Insert tab while editing a report
- **THEN** it offers Table, Column chart, Bar, Line, Pie and Crosstab and shows how many of the 20 blocks are used

#### Scenario: Disabled with a reason
- **WHEN** a model draft still has unsure items
- **THEN** Save model is disabled and its tooltip says how many items are left to check

### Requirement: Contextual ribbon tabs
Selecting something SHALL add a tinted contextual tab for it and make it active: Table tools, Chart tools or Crosstab tools for a block, and Join, Measure or Dimension tools for a model item. Clearing the selection SHALL remove the tab.

#### Scenario: Select a chart
- **WHEN** an editor clicks a chart block
- **THEN** a Chart tools tab appears with chart type, Turn into, Sort and limit, Block filter, Duplicate and Remove, and pressing Escape removes it

### Requirement: Reading and Editing
Documents that can be edited SHALL show a Reading | Editing switch in the title bar. Reading SHALL show the last saved state. Users who may not edit the document SHALL see "Reading · view only" instead.

#### Scenario: Viewer
- **WHEN** a viewer opens a report
- **THEN** the switch shows Reading · view only and no editing commands appear

### Requirement: Unsaved changes guard
Leaving Editing with unsaved changes SHALL ask Save, Don't save or Cancel. This applies when switching to Reading, closing the tab, signing out, or reloading or closing the browser. The browser's own prompt is used where the app can't show its dialog. Switching between tabs or opening File SHALL keep the changes without asking.

#### Scenario: Switch to Reading
- **WHEN** an editor with unsaved changes chooses Reading and then Don't save
- **THEN** the report shows its last saved revision and the changes are discarded

#### Scenario: Cancel
- **WHEN** an editor with unsaved changes closes the tab and chooses Cancel
- **THEN** the tab stays open in Editing with the changes

### Requirement: Search and commands
Search in the title bar (also Ctrl/Cmd+K) SHALL find reports, models, sources and fields of the active document's model by name, and ribbon commands available in the current context. Choosing a result SHALL open or run it.

#### Scenario: Open by search
- **WHEN** a user presses Ctrl+K, types "sales ov" and presses Enter
- **THEN** Sales overview opens as a document

### Requirement: Status bar
The workspace SHALL show a status bar for the active document. It shows facts about the document (such as block count, layout, unsaved state, problems, run status) and, for pages, Fit / Actual size and the zoom percentage.

#### Scenario: Problems shown
- **WHEN** a report in Editing has a block that is not set up yet
- **THEN** the status bar says so

### Requirement: Dialogs for single records
Editing one record in context SHALL use a modal dialog: a report filter, a schedule, Add user, and Save changes. Lists SHALL stay in File pages or panes. Dialogs SHALL trap focus, close on Escape and return focus to what opened them.

#### Scenario: Escape closes a dialog
- **WHEN** a user presses Escape in the edit-schedule dialog
- **THEN** it closes without saving and focus returns to the schedule they opened

### Requirement: API tokens panel
File › Account SHALL list the user's API tokens with name, access, expiry and last use, marking expired ones, and SHALL offer creating one, starting at 90 days, and revoking one after confirmation. A new token SHALL be shown once with a copy action and a warning that it cannot be shown again. The browser SHALL NOT store it.

#### Scenario: Create and copy
- **WHEN** a user creates a token
- **THEN** it is shown with Copy until they dismiss it with Done or Close, and never again

#### Scenario: Revoke
- **WHEN** a user confirms revoking a token
- **THEN** it disappears from the list

### Requirement: Dark theme contrast
In the dark theme, text SHALL have a contrast of at least 4.5:1 against the ground it is drawn on, including placeholders, hints, empty states and text on hovered or selected rows. Icons that carry meaning, focus indicators and the borders that identify form controls SHALL have at least 3:1, also while hovered. Disabled controls, decorative rules and decorative icons are exempt.

#### Scenario: Hint and placeholder text
- **WHEN** a user in the dark theme views a field's placeholder, a menu hint or a list's empty state
- **THEN** that text has a contrast of at least 4.5:1 against its ground, including while its row is hovered or selected

#### Scenario: Form control
- **WHEN** a user in the dark theme views a text field, select or outline button
- **THEN** its border has a contrast of at least 3:1 against its fill, including the fill while hovered

#### Scenario: Keyboard focus
- **WHEN** a user in the dark theme moves by keyboard through a menu, the ribbon or a form
- **THEN** the focused item has an indicator with at least 3:1 contrast against its ground

#### Scenario: Light theme unchanged
- **WHEN** a user in the light theme views the app, or anyone prints a report
- **THEN** its colours are the same as before this requirement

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

### Requirement: Deleting users screen
The File › Users preview SHALL offer Delete user, shown disabled with the reason for the admin's own account. It SHALL open a dialog that shows what the user owns and asks whether to transfer it to a chosen active editor or admin or delete it. Server rejections SHALL be shown in the dialog. After deleting, the user SHALL no longer be listed.

#### Scenario: Delete user
- **WHEN** an admin selects a user, chooses Delete user, picks a recipient for their content and confirms
- **THEN** the dialog closes and the user is no longer listed

#### Scenario: Own account
- **WHEN** an admin selects their own account
- **THEN** Delete user is shown disabled with the reason

#### Scenario: Rejected
- **WHEN** the server refuses a deletion because it would leave no admin with a password
- **THEN** the dialog shows the server's explanation and the user stays listed

### Requirement: Favourites on Home
File › Home SHALL list up to 8 of the user's favourite reports that they can view, by name, each opening in Reading, with a link to File › Reports filtered to Favourites when there are more. Once their reports have loaded and there are none, it SHALL explain how to star a report.

#### Scenario: Favourites on Home
- **WHEN** a user who starred "Sales overview" opens File › Home and chooses it under Favourites
- **THEN** Sales overview opens as a document in Reading

#### Scenario: No favourites
- **WHEN** a user with no favourites opens File › Home
- **THEN** once their reports have loaded, Favourites explains how to star a report

#### Scenario: Favourite no longer visible
- **WHEN** a user's favourite report moves to a folder they cannot view
- **THEN** File › Home no longer lists it under Favourites
