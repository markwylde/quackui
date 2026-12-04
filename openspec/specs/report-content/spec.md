# report-content Specification

## Purpose

Let authors organise a report into tabs and repeated sections and explain it with text and images.

## Requirements

### Requirement: Report tabs
Editors SHALL add, rename, reorder, duplicate and delete tabs, and move or copy blocks between tabs, each as one undo step. Tab names SHALL be 1 to 100 characters and unique in the report ignoring case. The last tab SHALL not be deletable; deleting a tab with blocks SHALL ask first. The report's layout mode SHALL apply to all tabs, and each tab SHALL have its own block positions.

#### Scenario: Delete and undo
- **WHEN** an editor deletes a tab with three blocks, confirms, and chooses Undo
- **THEN** the tab returns in the same place with its blocks and section

### Requirement: Viewing tabs
Reading and run documents SHALL show one tab at a time, chosen from an accessible tab bar shown when there is more than one tab. The chosen tab SHALL be part of the page URL; an unknown tab SHALL open the first. Report filters and prompts SHALL apply to all tabs. A hidden tab's data SHALL be queried when first shown, and SHALL never show relative periods resolved to different dates from the rest of the view.

#### Scenario: Shared tab link
- **WHEN** a viewer copies the URL while on the "Returns" tab with prompts answered
- **THEN** another user who opens it sees that tab with the same answers

#### Scenario: Tab switch across midnight
- **WHEN** a viewer opens Sales at 23:59, first opens Returns after midnight, and switches back, with a `today` filter
- **THEN** both tabs show and state the new date

### Requirement: Refresh covers every tab
Refresh Data SHALL recalculate all runnable blocks on every tab together, keeping the previous results if the refresh as a whole fails. Block errors SHALL be indicated on their tab.

#### Scenario: Error on a hidden tab
- **WHEN** a refresh succeeds but a block on another tab fails
- **THEN** the footer reports the error and that tab is marked

### Requirement: Sections
An editor SHALL be able to section a tab by one dimension, ascending or descending, and remove the section. A sectioned tab SHALL repeat its whole layout once per value, under a heading naming the dimension and value, with each data block showing only that value's data. Values SHALL be those present in any of the tab's data blocks after filters; empty values SHALL form a "No value" section, sorted last.

#### Scenario: Section by region
- **WHEN** a tab with a table and a chart is sectioned by Region and data exists for North and South
- **THEN** it shows North with both blocks filtered to North, then South likewise

#### Scenario: Value missing from one block
- **WHEN** a region has sales but no returns
- **THEN** its section shows the sales block with data and the returns block with no data

### Requirement: Sectioned block results
Each data block in a section SHALL show what it would show with a filter on that section's value, including its sort, top N and engine-computed totals. A block that cannot be broken by the dimension SHALL show the reason once on the tab, without stopping other blocks.

#### Scenario: Top 3 per region
- **WHEN** a top 3 products table is sectioned by Region
- **THEN** each region shows its own top 3

### Requirement: Sectioned block interaction
A crosstab's Max rows SHALL limit its rows, not its cells, in each section. Chart display limits and paging SHALL work per rendered block. Drilling SHALL apply to that block in every section and SHALL not be offered on the section dimension.

#### Scenario: Crosstab with columns
- **WHEN** a crosstab with Max rows 3 and five month columns is sectioned by Region
- **THEN** each region shows up to 3 rows with all their months, and totals matching a crosstab filtered to that region

### Requirement: Section limits
A sectioned tab SHALL show at most 100 sections and SHALL say when values are omitted. A block's Max rows cut SHALL be noted only in the sections it cut. A result cut by the server's row cap SHALL make that block incomplete in every section, including for charts that need complete data, with a tab warning that sections may be missing. The layout SHALL be edited in the first section; with no sections, Editing SHALL show it empty of data and still editable.

#### Scenario: Too many values
- **WHEN** a tab is sectioned by a dimension with 300 values
- **THEN** the first 100 in section order are shown, with a note that more exist

#### Scenario: No matching data
- **WHEN** filters leave a sectioned tab with no section values
- **THEN** Reading says there is no data, and an editor can still select, move and configure the tab's blocks

### Requirement: Text blocks
Editors SHALL be able to add text blocks of up to 5,000 characters supporting headings, paragraphs, bold, italic, inline code, bulleted and numbered lists, and links. Text blocks SHALL be movable, resizable and duplicable like other blocks, SHALL scroll when content exceeds their size, and SHALL never send a query. Turn into SHALL apply only to data blocks: menus SHALL not offer it for text or image blocks, and commands SHALL refuse it without changing anything.

#### Scenario: Add a note
- **WHEN** an editor adds a text block containing a heading and a list and saves
- **THEN** Reading shows them formatted

#### Scenario: Convert an image by command
- **WHEN** a command asks to turn an image block into a table
- **THEN** it is refused and the image block is unchanged

### Requirement: Safe text rendering
HTML in text SHALL be shown as literal text and never interpreted. Images and other embeds SHALL not render. Links SHALL be limited to `http`, `https` and `mailto`; others SHALL show as text. Links SHALL open in a new tab without giving the target access to the report page.

#### Scenario: Script attempt
- **WHEN** a text block contains `<img src=x onerror=alert(1)>` and `[go](javascript:alert(1))`
- **THEN** both show as inert text and nothing executes or loads

### Requirement: Image uploads
Editors SHALL be able to upload PNG, JPEG or WebP images of at most 2 MiB and 4096 pixels per side to a report, with at most 20 MiB and 50 images per report, including under concurrent uploads. The file's content SHALL decide its type. Other content, including SVG, SHALL be rejected with the reason. Image blocks SHALL not accept URLs.

#### Scenario: Disguised SVG
- **WHEN** an SVG file renamed `logo.png` is uploaded
- **THEN** it is rejected and nothing is stored

#### Scenario: Viewer upload
- **WHEN** a user with the viewer role calls the upload route for any report id
- **THEN** the API answers 403

#### Scenario: Editor without access
- **WHEN** an editor uploads to a report they can't view, or one they can view but not edit
- **THEN** the API answers 404 for the first and 403 for the second

#### Scenario: Parallel uploads
- **WHEN** uploads sent together would take a report past 50 images
- **THEN** only those within the limit are stored

### Requirement: Image blocks
An image block SHALL show one of its report's images without distortion (contain or cover), with alternative text of up to 300 characters unless marked decorative. It SHALL never query. Without an image it SHALL be saveable and show "Not set up yet". A save naming an image the report does not have, or giving an image neither alternative text nor the decorative mark, SHALL be rejected with `invalid_report`.

#### Scenario: Missing alternative text
- **WHEN** an editor saves a non-decorative image block with an image and no alternative text
- **THEN** the save is rejected with a problem naming the block

### Requirement: Image access and lifetime
An image SHALL be served only to signed-in users who may view its report, or as part of a share link's or embedded view when the saved report uses it, and in a form that cannot execute as a page. Duplicating a report SHALL copy the images its current definition uses. An image referenced by the report, by a retained run or by a kept revision SHALL be kept; deleting the report SHALL delete its images.

#### Scenario: Removed logo in history
- **WHEN** an image block is removed after a run
- **THEN** the run still shows the image

#### Scenario: Removed logo restored
- **WHEN** an image block is removed and saved, a day passes, and the earlier revision is restored
- **THEN** the restored report shows the image

#### Scenario: Share link
- **WHEN** a share link of a report with an image block is viewed
- **THEN** that image is part of the view, and the image's own address still needs a session

#### Scenario: Embedded view
- **WHEN** a report with an image block is viewed through an embed token
- **THEN** that image is part of the view

### Requirement: Content write protection
A client that does not understand tabs, sections or content blocks SHALL not be able to drop them by saving.

#### Scenario: Outdated editor
- **WHEN** an editor tab loaded before this feature saves a report with two tabs
- **THEN** the save is rejected asking the user to reload, and both tabs remain

### Requirement: Images counted toward limits
The per-report image limits SHALL count the images the report's current definition uses and those uploaded within the last day. Images kept only for runs or past revisions SHALL not count.

#### Scenario: History doesn't block uploads
- **WHEN** a report's past revisions keep 50 images older than a day that its current definition no longer uses
- **THEN** an editor can still upload a new image
