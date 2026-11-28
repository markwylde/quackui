# Spec Delta

## MODIFIED Requirements

### Requirement: Models screens
File › Models SHALL list models with name, sources, current version, status, last updated time and how many reports use them, with a preview of the selected model. Opening a model SHALL open a model document showing the field tree that reports use:
- dimensions grouped by table or folder, with hierarchies shown as nested levels;
- measures with their aggregation and whether they add up;
- the model's joins;
- its version history and the reports that use it.

Editors and viewers SHALL see the model document as view only. Admins SHALL be able to start New model from File › New (choose one or more sources, then review the draft in an unsaved draft document) and switch a model to Editing (the same review document, prefilled with the current version). Admins SHALL be able to delete a model from its preview; while reports use it, Delete SHALL be disabled and say how many.

#### Scenario: Create from a sample
- **WHEN** an admin creates a model from the retail source, reviews every unsure item and saves
- **THEN** the model appears in File › Models at version 1 with status `ok`, and its document shows the date, product and store hierarchies

#### Scenario: Needs review visible
- **WHEN** a model is `needs_review`
- **THEN** the list shows the status and the preview and document explain what changed and which items broke

#### Scenario: Editor opens a model
- **WHEN** an editor opens the Retail model
- **THEN** its document shows Reading · view only, with New report on this model but no Editing

#### Scenario: Delete an unused model
- **WHEN** an admin deletes a model no report uses and confirms
- **THEN** it disappears from File › Models and any open tab for it closes

## ADDED Requirements

### Requirement: Draft review document
The draft and edit document SHALL list items with filters for To check, All, Joins, Measures and Dimensions, To check first. Each unsure item SHALL show its reason and Accept, Change and Remove. Next to check (F8) SHALL select the next unreviewed item. Selecting an item SHALL show its properties in the Properties pane and a contextual tab for its kind. The status bar SHALL show how many items remain to check.

#### Scenario: Next to check
- **WHEN** an admin with three unreviewed items accepts the selected one and presses F8
- **THEN** the next unreviewed item is selected and the status bar says 2 to check
