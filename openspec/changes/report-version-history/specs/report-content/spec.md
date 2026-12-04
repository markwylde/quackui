# Spec Delta

## ADDED Requirements

### Requirement: Images counted toward limits
The per-report image limits SHALL count the images the report's current definition uses and those uploaded within the last day. Images kept only for runs or past revisions SHALL not count.

#### Scenario: History doesn't block uploads
- **WHEN** a report's past revisions keep 50 images older than a day that its current definition no longer uses
- **THEN** an editor can still upload a new image

## MODIFIED Requirements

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

### Requirement: Image access and lifetime
An image SHALL be served only to signed-in users who may view its report, or as part of a share link's view when the saved report uses it, and in a form that cannot execute as a page. Duplicating a report SHALL copy the images its current definition uses. An image referenced by the report, by a retained run or by a kept revision SHALL be kept; deleting the report SHALL delete its images.

#### Scenario: Removed logo in history
- **WHEN** an image block is removed after a run
- **THEN** the run still shows the image

#### Scenario: Removed logo restored
- **WHEN** an image block is removed and saved, a day passes, and the earlier revision is restored
- **THEN** the restored report shows the image

#### Scenario: Share link
- **WHEN** a share link of a report with an image block is viewed
- **THEN** that image is part of the view, and the image's own address still needs a session
