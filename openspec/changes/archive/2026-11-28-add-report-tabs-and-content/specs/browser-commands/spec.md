# Spec Delta

## ADDED Requirements

### Requirement: Report content commands
Browser commands SHALL manage and switch tabs, move blocks between tabs, set sections, create and edit text and image blocks, upload images and inspect sectioned results, with the interface's permissions, validation, undo and limits. Block commands given no tab SHALL act on the active tab.

#### Scenario: Build a cover tab
- **WHEN** an agent adds a tab, uploads an image and adds text and image blocks
- **THEN** it receives their ids and the canvas shows them as unsaved draft changes
