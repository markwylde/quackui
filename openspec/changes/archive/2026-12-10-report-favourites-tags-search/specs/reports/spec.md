# Spec Delta

## MODIFIED Requirements

### Requirement: Report access by role
Users SHALL list, open and run only reports they can view. Creating, editing, renaming, duplicating, moving and deleting SHALL follow the effective report permissions of `access-control`. Viewers' writes, other than their own favourites, SHALL return 403 for any report id. For others, writing a visible report without edit SHALL return 403, and requests for a hidden report SHALL return 404. A report created without a folder SHALL go to the creator's My reports. Writes SHALL be CSRF-protected.

#### Scenario: Viewer opens a report
- **WHEN** a viewer opens a report they can view
- **THEN** they see its blocks with data and no Edit, Duplicate or Delete actions, and a save request returns 403

#### Scenario: Duplicate
- **WHEN** an editor with edit on its folder duplicates "Sales overview" into that folder
- **THEN** a new report "Sales overview (copy)" with the same model and definition exists at revision 1, owned by that editor

#### Scenario: Viewer stars a report
- **WHEN** a viewer marks a report they can view as a favourite
- **THEN** it succeeds, and marking a report they cannot view answers 404 with the same body as for an unknown id

### Requirement: Browsing report folders
File › Reports SHALL show the folders the user can see, including My reports, and list the selected folder's viewable reports. Searching, the Favourites toggle and the Tag filter SHALL each cover all viewable reports whichever folder is selected, and SHALL show each result's folder. Searching SHALL match as Report content search describes and SHALL show where each result matched when that was not only the name. Move SHALL appear only when permitted.

#### Scenario: Search across folders
- **WHEN** a user searches for a report that is in a subfolder
- **THEN** it is listed with its folder, and reports they cannot view are not

#### Scenario: Match shown
- **WHEN** a user searches "churn" and a report's only match is a text block reading "Churn by month"
- **THEN** the report is listed with "Text: Churn by month" under its name

## ADDED Requirements

### Requirement: Report tags
A report SHALL hold 0 to 10 tags. A tag SHALL be trimmed, 1 to 32 characters, without control characters, and unique on the report ignoring case; repeats in other cases SHALL be dropped, keeping the first. Tags SHALL be shown to everyone who can view the report. Changing them SHALL need edit on the report and SHALL NOT change the revision, last saved time or last editor.

#### Scenario: Tag a report
- **WHEN** an editor with edit on "Sales overview" sets its tags to "Finance" and "Monthly"
- **THEN** its summary lists both tags, its revision and last saved time are unchanged, and a viewer of the report sees the tags too

#### Scenario: Case-insensitive duplicate
- **WHEN** an editor sets a report's tags to "Finance", "finance" and "Ops"
- **THEN** the report's tags are "Finance" and "Ops"

#### Scenario: Clear tags
- **WHEN** an editor sets a report's tags to none
- **THEN** the report has no tags

#### Scenario: Invalid tags
- **WHEN** an editor sets 11 distinct tags, a tag of 33 characters, an empty tag or a tag containing a line break
- **THEN** the API answers 400 `bad_request` and the tags are unchanged

#### Scenario: Who may tag
- **WHEN** a user with view but not edit on a report sets its tags
- **THEN** the API answers 403; a global viewer gets 403 for any report id, and an editor gets 404 for a report they cannot view

### Requirement: Concurrent tag changes
A tag change MAY name the tags it was made from. When the report's current tags differ, the API SHALL answer 409 `stale_tags` with the current tags and change nothing, and File › Reports SHALL show the current tags and say so.

#### Scenario: Someone else tagged first
- **WHEN** two editors see a report tagged "Finance", one adds "Ops", and the other then adds "Monthly"
- **THEN** the second change is refused with 409 `stale_tags`, the report stays tagged "Finance" and "Ops", and the second editor sees both

### Requirement: Tags travel with the report
Duplicate SHALL copy tags. Saving a report SHALL keep its tags, and a tag change SHALL NOT make an open editor's next save stale. Restoring an earlier revision SHALL keep the current tags, because tags are not part of revisions.

#### Scenario: Duplicate keeps tags
- **WHEN** an editor duplicates a report tagged "Finance"
- **THEN** the copy is tagged "Finance"

#### Scenario: Save after tagging
- **WHEN** an editor opens revision 3, another editor tags the report "Monthly", and the first editor saves
- **THEN** the save makes revision 4 and the report is still tagged "Monthly"

#### Scenario: Restore keeps tags
- **WHEN** a report tagged "Finance" is restored to a revision from before it was tagged
- **THEN** it is still tagged "Finance"

### Requirement: Editing tags
The report preview in File › Reports SHALL show the report's tags and, for users who can edit it, let them add and remove tags. Adding a tag SHALL suggest tags already used on reports the user can view. Users who cannot edit SHALL see the tags without controls.

#### Scenario: Add a tag from the preview
- **WHEN** an editor selects a report, adds the tag "Monthly" in its preview and confirms
- **THEN** the tag appears on the report's row and preview without reopening the page

#### Scenario: Remove a tag
- **WHEN** an editor removes "Monthly" from a report's preview
- **THEN** the row and preview no longer show it

#### Scenario: Read-only tags
- **WHEN** a viewer selects a tagged report
- **THEN** the preview shows its tags with no add or remove controls

### Requirement: Favourite reports
Any signed-in user SHALL be able to mark and unmark a report they can view as a favourite; both SHALL be idempotent. Favourites SHALL be personal: a report's summary SHALL say whether it is the caller's favourite and SHALL NOT reveal anyone else's. Marking or unmarking a report the user cannot view SHALL answer 404. A favourite on a report the user can no longer view SHALL not be listed, and SHALL be listed again if they regain access. Deleting a report or user SHALL remove its favourites.

#### Scenario: Star a report
- **WHEN** a viewer marks "Sales overview" as a favourite
- **THEN** its summary says it is their favourite, and another user's summary of it says it is not

#### Scenario: Unstar twice
- **WHEN** a user unmarks a favourite and then unmarks it again
- **THEN** both succeed and the report is not their favourite

#### Scenario: Access lost
- **WHEN** a user's favourite report moves to a folder they cannot view
- **THEN** it is no longer in their favourites, and it returns when they are given view on that folder

#### Scenario: Report deleted
- **WHEN** a starred report is deleted
- **THEN** no favourite of it remains

### Requirement: Favourites and tags in File › Reports
File › Reports SHALL show on each row a star that marks or unmarks the report without opening it, and the report's tags. The preview SHALL show the same star. The page SHALL offer a Favourites toggle and a Tag filter listing, once each ignoring case, the tags on reports the user can view. Tag filtering SHALL ignore case. These filters SHALL combine with each other, the model filter and search.

#### Scenario: Only favourites
- **WHEN** a user turns on Favourites with a folder selected
- **THEN** the list shows only the reports they starred, from every folder

#### Scenario: Filter by tag
- **WHEN** reports are tagged "Finance" and "finance", and a user picks Finance and the model Retail
- **THEN** the Tag filter offers Finance once and the list shows only Retail reports with either tag

#### Scenario: Hidden tags not offered
- **WHEN** a tag is only on reports a user cannot view
- **THEN** the Tag filter doesn't offer it

#### Scenario: Star from the row
- **WHEN** a user clicks the star on a row
- **THEN** the report becomes a favourite and is not opened

### Requirement: Report content search
Searching reports SHALL require each word of the query, ignoring case, to appear in at least one place: the report's name, description, tags, tab names, block titles, text block text as displayed, alt text of non-decorative images, column header text, prompt labels or report calculation labels. It SHALL cover only reports the user can view and SHALL NOT match model field ids or labels, chart options, or data. An empty or blank query SHALL not search.

#### Scenario: Search by block title
- **WHEN** a user searches "margin trend" and a report has a chart titled "Margin trend by month"
- **THEN** that report is listed and its match is "Title: Margin trend by month"

#### Scenario: Words across places
- **WHEN** a user searches "finance churn" and a report is tagged "Finance" and has a text block mentioning churn
- **THEN** that report is listed

#### Scenario: Markdown is searched as displayed
- **WHEN** a text block reads `**Churn** see [notes](https://example.com/x)` and a user searches "https"
- **THEN** that report is not listed for that text, and searching "churn notes" lists it

#### Scenario: Field ids don't match
- **WHEN** a table uses the field `orders.net_amount` with no header text and a user searches "net_amount"
- **THEN** that report is not listed for its field

#### Scenario: Hidden report not found
- **WHEN** a user searches for text that only appears in a report they cannot view
- **THEN** no report is listed

### Requirement: Search API
`GET /api/reports` SHALL take an optional `q` of at most 200 characters, answering 400 `bad_request` when longer; with `folderId` it SHALL search that folder only. With a non-blank `q`, each listed report SHALL carry a match naming where it matched, as Search match describes.

#### Scenario: Query too long
- **WHEN** a user calls `GET /api/reports` with a `q` of 201 characters
- **THEN** the API answers 400 `bad_request`

### Requirement: Search match
A match SHALL name one place, `name`, `description`, `tag`, `tab`, `title`, `text`, `image`, `column`, `prompt` or `calculation`, with its text shortened around the matched word. When the name holds every word the match SHALL be the name; otherwise it SHALL be the first other place, in that order, holding a word the name lacks.

#### Scenario: Name match
- **WHEN** a user calls `GET /api/reports?q=sales` and "Sales overview" is listed
- **THEN** its match is `name` with "Sales overview"

#### Scenario: Name and content
- **WHEN** a user searches "sales churn" and "Sales overview" has a text block mentioning churn
- **THEN** its match is `text` with the churn text
