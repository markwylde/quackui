# Spec Delta

## MODIFIED Requirements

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
