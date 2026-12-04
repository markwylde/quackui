# report-embedding Specification

## Purpose

Lets another application show QuackUI reports inside its own pages, to its own users, through short-lived signed tokens that carry the user's group and attribute values so row and column security apply.

## Requirements

### Requirement: Embedding apps
Admins SHALL be able to create, list, change and delete embedding apps. An app SHALL have a name of 1 to 100 characters unique ignoring case, 1 to 20 allowed origins and 1 to 20 groups other than Everyone. There SHALL be at most 100 apps. Deleting an app SHALL be the way to stop its embeds; there is no global switch. Only admins SHALL list or change apps, and only with a session; API tokens SHALL be refused.

#### Scenario: Create
- **WHEN** an admin creates an app "Portal" with origin `https://portal.example.com` and group "UK Sales"
- **THEN** it is listed with its id, name, origins, groups, creation time and last use

#### Scenario: Duplicate name
- **WHEN** an admin creates or renames an app to a name in use, in another letter case
- **THEN** the API answers 409 and nothing changes

#### Scenario: Non-admin
- **WHEN** an editor lists or creates apps
- **THEN** the API answers 403

#### Scenario: API token
- **WHEN** an admin's API token lists apps
- **THEN** the request is refused

#### Scenario: Everyone as a group
- **WHEN** an admin lists Everyone among an app's groups
- **THEN** the API answers 400

### Requirement: Allowed origins
Each allowed origin SHALL be a scheme, host and optional port with no path, query, fragment, user or wildcard. It SHALL use `https`, or `http` only for `localhost` or a loopback address. Origins SHALL be stored in their canonical form and duplicates SHALL count once.

#### Scenario: Path given
- **WHEN** an admin enters `https://portal.example.com/app`
- **THEN** the API answers 400

#### Scenario: Plain http
- **WHEN** an admin enters `http://portal.example.com`
- **THEN** the API answers 400, and `http://localhost:5173` is accepted

#### Scenario: Canonical form
- **WHEN** an admin enters `HTTPS://Portal.Example.com:443`
- **THEN** it is stored and shown as `https://portal.example.com`

### Requirement: Signing secret
Creating an app SHALL return a random signing secret of at least 256 bits once; later responses SHALL NOT hold it. The secret SHALL be stored only encrypted with the installation's secret key. Without a configured secret key creating or rotating SHALL answer 409 `secret_key_missing`. Rotating SHALL return a new secret once and the old one SHALL stop at once, with no grace period.

#### Scenario: Secret shown once
- **WHEN** an admin creates an app
- **THEN** the response holds the secret, and listing apps does not

#### Scenario: Stored data
- **WHEN** the database is read without the secret key
- **THEN** no app's secret can be recovered from it

#### Scenario: Rotate
- **WHEN** an admin rotates an app's secret
- **THEN** tokens signed with the old secret are refused from the next view

#### Scenario: No secret key
- **WHEN** an admin creates an app on an installation without `QUACKUI_SECRET_KEY`
- **THEN** the API answers 409 `secret_key_missing`

### Requirement: Embed tokens
An embed token SHALL be a compact JWS signed with HMAC-SHA256 by the app's secret, holding the app id (`iss`), a report id (`report`), a group id (`group`), an external user id (`sub`, 1 to 200 characters), `iat` and `exp`. Its lifetime `exp − iat` SHALL be at most 600 seconds and `iat` SHALL NOT be more than 60 seconds in the future. Other algorithms, `none` included, tokens over 8 KiB and tokens not strictly base64url-encoded SHALL be refused.

#### Scenario: Valid token
- **WHEN** a host signs a token for a report its group can view, valid for 5 minutes
- **THEN** the embed page shows the report

#### Scenario: Too long-lived
- **WHEN** a token's `exp` is 30 minutes after its `iat`
- **THEN** it is refused as invalid

#### Scenario: Issued in the future
- **WHEN** a token's `iat` is a year ahead and its `exp` 5 minutes after that
- **THEN** it is refused as invalid

#### Scenario: Wrong algorithm
- **WHEN** a token's header names `none` or `HS512`
- **THEN** it is refused as invalid

#### Scenario: Wrong app
- **WHEN** a token signed by app A is opened at app B's embed address
- **THEN** it is refused as invalid

### Requirement: Bearer tokens
A token SHALL be a bearer credential: whoever holds it MAY view until it expires, from any client. Allowed origins SHALL control only framing.

#### Scenario: Token replayed
- **WHEN** a valid token is sent from a script outside any allowed origin before it expires
- **THEN** the view is answered, counted against the address's view limit and audited

### Requirement: Token answers
A view SHALL answer 401 `embed_token_invalid` for a malformed token, an unknown app, a wrong signature or bad claims, with one body; 401 `embed_token_expired` only for a correctly signed token past its expiry; and 404 `embed_not_found` when the token is valid but its group is not one of the app's or the report is unknown or not viewable by the embedded principal. Responses SHALL NOT be cacheable.

#### Scenario: Expired
- **WHEN** a correctly signed token is used after `exp`
- **THEN** the API answers 401 `embed_token_expired`

#### Scenario: Forged token
- **WHEN** a token for an existing app has a wrong signature, or names an unknown app
- **THEN** both answers are 401 `embed_token_invalid` with the same body

#### Scenario: Group not allowed
- **WHEN** a correctly signed token names a group that is not one of the app's
- **THEN** the API answers 404 `embed_not_found`

### Requirement: User attributes in a token
A token MAY carry `attributes`, an object from user attribute name (matched ignoring case) to at most 1,000 values. Values SHALL follow the attribute's kind and value rules, for manual and single sign-on attributes alike. An unknown name or a value that doesn't fit SHALL make the token invalid. The embedded principal SHALL have exactly these values and none stored in QuackUI.

#### Scenario: Region from the host
- **WHEN** row security is on and the group's rule is Region is the user's Region, and the token holds `{"Region": ["UK"]}`
- **THEN** the view holds only UK rows and says data is limited

#### Scenario: No attribute values
- **WHEN** the same token holds no Region
- **THEN** the view holds no rows and says none are available

#### Scenario: Wrong kind
- **WHEN** a token gives a number attribute the value "abc"
- **THEN** it is refused as invalid

#### Scenario: Unknown attribute
- **WHEN** a token names an attribute that doesn't exist
- **THEN** it is refused as invalid

#### Scenario: Attribute renamed
- **WHEN** an admin renames Region to Territory
- **THEN** tokens naming Region are refused as invalid until the host sends Territory

### Requirement: Embedded data access
An embedded view SHALL read data as a viewer who is in the token's group and Everyone and no other group, with the token's attribute values. The report SHALL be viewable by that principal, through grants of the group or of Everyone: view on its folder and use of its model. Everyone's row rules apply too, so an unrestricted Everyone rule gives all rows. Row security and column security SHALL apply from current rules, grants and protections.

#### Scenario: Group rows
- **WHEN** row security is on, Everyone has no rule, and the token names "UK Sales", whose rule is Country is "UK"
- **THEN** the view holds only UK rows

#### Scenario: Folder not shared with the group
- **WHEN** the group has use of the model but no access to the report's folder
- **THEN** the API answers 404 `embed_not_found`

#### Scenario: Hidden column
- **WHEN** a block uses a column hidden from the group
- **THEN** that block says it can't be shown and other blocks show data

#### Scenario: Rule changed
- **WHEN** an admin changes the group's row rule
- **THEN** the next view follows the new rule

### Requirement: Embedded view content
An embedded view SHALL carry the same content as a share link view: the report's name, data time, tabs and blocks computed on that view with prompt defaults, as an explicit list of fields without SQL, filters, formulas or error details. Viewers SHALL NOT be able to edit, query, drill, change prompts or export.

#### Scenario: Filters
- **WHEN** a report has a filter that is not a prompt and a calculation
- **THEN** results respect them and the response holds neither the filter's values nor the formula

#### Scenario: Failing block
- **WHEN** one block's query fails
- **THEN** that block says it can't be shown and the others show data

### Requirement: Release of an embedded view
Before a computed view is returned, the app, its secret and its groups, and that the principal can still view the report, SHALL be checked again, and the report's revision and the principal's access compared with those the view was computed from. If the token no longer works the answer SHALL be its 401 or 404; if the report or access changed the answer SHALL be 503 with `Retry-After` and no data. The check and the audit entry SHALL be one transaction. The app's last-use time SHALL be written after it, at most once a minute, and a failure to write it SHALL NOT fail the view.

#### Scenario: Rotated during a view
- **WHEN** an app's secret is rotated or the app deleted while a view's queries run
- **THEN** the answer is 401 `embed_token_invalid` and no data is returned

#### Scenario: Folder access removed during a view
- **WHEN** an admin removes the group's grant on the report's folder while a view's queries run
- **THEN** the answer is 404 `embed_not_found` and no data is returned

#### Scenario: Report edited during a view
- **WHEN** an editor saves the report while its queries run
- **THEN** the answer is 503 without data

#### Scenario: Entry can't be written
- **WHEN** the audit entry can't be stored
- **THEN** no data is returned

### Requirement: Embedded view limits
Embedded views SHALL compute in their own bounded slots and waiting line, separate from share link views and exports; further views SHALL get 503 with `Retry-After`. Views SHALL be limited to 300 per app and client address in 15 minutes, then 429. Views SHALL obey the export time limit and the limits on query and report size.

#### Scenario: Busy
- **WHEN** the line for embedded views is full
- **THEN** an embedded view gets 503, and share link and export slots are untouched

#### Scenario: Reloading
- **WHEN** an address opens an app's embeds 300 times in 15 minutes
- **THEN** the next view gets 429 and runs no query

### Requirement: Framing by allowed origins
The page at `/embed/<app id>` SHALL be framable only by that app's allowed origins, read when the page is requested, and SHALL NOT be stored by caches. For an unknown or malformed app id, or when origins can't be read, framing SHALL stay denied. Every other page SHALL keep denying framing. The page request and the embedded API requests SHALL get the same time limits as share link views.

#### Scenario: Allowed origin
- **WHEN** a page on `https://portal.example.com`, an origin of app A, frames `/embed/<A>`
- **THEN** the browser shows it

#### Scenario: Other origin
- **WHEN** a page on another origin frames `/embed/<A>`
- **THEN** the browser refuses to show it

#### Scenario: Other page
- **WHEN** an allowed origin frames `/reports` or `/share`
- **THEN** the browser refuses to show it

#### Scenario: Origin removed
- **WHEN** an admin removes an origin from an app
- **THEN** the next load of the embed page from that origin is refused

### Requirement: Embed page token handling
The embed page SHALL read the token from the address fragment, so it is never sent in a request path, remove it from the address, and send it only in a request body. It SHALL offer no browser commands and no navigation into QuackUI.

#### Scenario: Fragment removed
- **WHEN** the embed page has read its token
- **THEN** the page's address no longer holds it, and no request path or query string ever did

### Requirement: Embedded page
The embed page SHALL show the report compactly, filling the frame without QuackUI's header, page frame or logo, and follow `?theme=light` or `?theme=dark` or else the system theme. It SHALL say briefly when the token has expired, when the report isn't available, or when to try again.

#### Scenario: Compact view
- **WHEN** a valid token is opened in a 800×600 frame
- **THEN** the report's tabs and blocks fill the frame with no QuackUI chrome

#### Scenario: Expired token
- **WHEN** the API answers `embed_token_expired`
- **THEN** the page says the session has expired and to reload the host page

#### Scenario: Not available
- **WHEN** the API answers 401 `embed_token_invalid` or 404
- **THEN** the page says the report isn't available here

### Requirement: Embedding page
Admins SHALL have File › Embedding listing apps with name, origins, groups and last use. They SHALL be able to create an app, see its secret once with Copy and an example of the token's claims and the iframe address, change its name, origins and groups, rotate its secret and delete it, each destructive action after confirmation. Other users SHALL NOT see the page.

#### Scenario: Create and copy
- **WHEN** an admin creates an app
- **THEN** its secret is shown with Copy, and closing the dialog removes it from the page for good

#### Scenario: Rotate
- **WHEN** an admin rotates a secret and confirms
- **THEN** the new secret is shown once and the dialog says the old one has stopped working

#### Scenario: Non-admin
- **WHEN** an editor opens the page's address
- **THEN** a not-authorised message shows

### Requirement: Groups of an app
Deleting a group SHALL remove it from every app. Tokens naming a group that is no longer one of the app's SHALL get 404 `embed_not_found`.

#### Scenario: Group deleted
- **WHEN** an admin deletes a group that an app lists
- **THEN** the app no longer lists it and tokens naming it get 404
