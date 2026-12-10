# definitions-as-code Specification

## Purpose

Lets teams keep semantic models and shared reports as a stable text file in Git, review changes to them, and promote them between QuackUI environments with per-environment source and folder mapping, without exporting secrets.

## Requirements

### Requirement: Definitions bundle
The system SHALL represent exported models and reports as one JSON document, the definitions bundle, with `format` `quackui.definitions/v1` and the lists `sources`, `models` and `reports`. Items SHALL refer to each other by name: a report names its model and folder path, a model binds each alias to a source key. A folder path SHALL be the list of folder names from a shared top-level folder down, written `/Shared/Finance` below for short.

#### Scenario: Bundle content
- **WHEN** an admin exports the model "Sales" and its report "Monthly" in `/Shared/Finance`
- **THEN** the bundle has `format` `quackui.definitions/v1`, a model named "Sales" whose bindings name source keys listed in `sources`, and a report with model "Sales", folder `["Shared", "Finance"]`, name "Monthly" and its tags

#### Scenario: No database identity
- **WHEN** a bundle is exported
- **THEN** it holds no model, report, folder or source ids, no version or revision numbers, no timestamps and no user names

#### Scenario: Inconsistent bundle
- **WHEN** a bundle lists a source key twice, binds a model alias to a key not in `sources`, or has an image block with an image id
- **THEN** preview and import answer 400 naming where the bundle is invalid

### Requirement: Deterministic export
Exporting the same models and reports from the same state SHALL produce byte-identical output: object keys sorted by code point at every depth, models sorted by name, reports by folder path, model and name, sources by key (names compared by lower-cased code points, then exactly), two-space indentation and a trailing newline.

#### Scenario: Repeat export
- **WHEN** an admin exports the same selection twice without changes in between
- **THEN** both files are byte-identical

#### Scenario: Unrelated change
- **WHEN** one report's description changes between two exports of everything
- **THEN** the only lines that differ are within that report's entry

### Requirement: Export without secrets
A bundle SHALL list a source only by its key, kind (`data`, `uploads` or `postgres`) and path or name: a data file's path, an uploaded file's name, a Postgres source's name. It SHALL NOT contain connection details, credentials, file contents, catalogs, fingerprints or storage paths. It SHALL NOT contain permissions, grants, row or column security, user attributes, schedules, share links, favourites or report images.

#### Scenario: Postgres source
- **WHEN** a model over a Postgres source named "warehouse" is exported
- **THEN** the bundle lists source key `postgres:warehouse` with kind `postgres`, and no host, port, user, database or password appears anywhere in the file

#### Scenario: Uploaded source
- **WHEN** a model over an uploaded file `q3.csv` is exported
- **THEN** the bundle lists source key `uploads:q3.csv` and no source id appears in the file

#### Scenario: Two uploads with one name
- **WHEN** an export holds two models over different uploads both named `q3.csv`
- **THEN** their keys are `uploads:q3.csv` and `uploads:q3.csv#2`, in the order of the models' names

#### Scenario: Images left out
- **WHEN** a report with an image block is exported
- **THEN** the block is exported with its layout, alt text and fit but no image

### Requirement: What can be exported
Export SHALL be of chosen models and chosen reports in shared folders, or of all models and all shared reports. Choosing a report SHALL include its model. Reports in a user's My reports SHALL NOT be exportable. An empty selection, or one naming an unknown model or report, SHALL be refused.

#### Scenario: Report brings its model
- **WHEN** an admin exports only the report "Monthly" on model "Sales"
- **THEN** the bundle holds the model "Sales" and the report

#### Scenario: Everything
- **WHEN** an admin exports everything while some reports are in users' My reports
- **THEN** the bundle holds every model and every shared report, and no private report

#### Scenario: Private report refused
- **WHEN** an export names a report in someone's My reports
- **THEN** it answers 400 and nothing is exported

#### Scenario: Unknown or empty selection
- **WHEN** an export names no models or reports, or an id that doesn't exist
- **THEN** it answers 400 or 404 and nothing is exported

#### Scenario: Unsupported chart
- **WHEN** a chosen report has a chart this version can't read
- **THEN** the export answers 409 naming the report rather than exporting a stripped definition

### Requirement: Drill-through references
A drill-through to another report SHALL be exported as that report's folder path, model and name; the target need not be in the bundle. A drill-through to a report that no longer exists or is in My reports SHALL be left out of the export.

#### Scenario: Drill-through target
- **WHEN** a report drills through to "Detail" in `/Shared/Finance` on model "Sales"
- **THEN** the exported block names the target by folder `["Shared", "Finance"]`, model "Sales" and name "Detail", not by id

#### Scenario: Dangling target on export
- **WHEN** a report drills through to a deleted report
- **THEN** the exported block has no drill-through

#### Scenario: Unnamed target kept on import
- **WHEN** a bundle updates an existing report whose block drills through to a report in My reports or to a deleted report, and the bundled block has no drill-through
- **THEN** the stored drill-through is kept, and a round trip shows the report as unchanged

### Requirement: Admin only
Export, preview and import SHALL be for admins. API tokens SHALL be accepted: export and preview with `admin:read`, import with `admin:write`.

#### Scenario: Editor refused
- **WHEN** an editor calls the export, preview or import endpoint
- **THEN** it answers 403

#### Scenario: Read-only CI token
- **WHEN** an admin's token with only `admin:read` previews a bundle and then imports it
- **THEN** the preview succeeds and the import answers 403

#### Scenario: Write token
- **WHEN** an admin's token with `admin:write` exports, previews and imports
- **THEN** all three succeed

### Requirement: Bundle limits
A bundle SHALL hold at most 200 models and 2,000 reports and be at most 16 MB of text. A larger bundle SHALL be refused before anything is checked. An export that would exceed a limit SHALL be refused with the limit, rather than written.

#### Scenario: Too many reports
- **WHEN** a bundle with 2,001 reports is previewed
- **THEN** it answers 400 saying the limit

#### Scenario: Export too large
- **WHEN** an admin exports everything from an environment with 201 models
- **THEN** it answers 400 saying the limit, and no file is returned

### Requirement: Preview an import
Previewing an import SHALL parse and check the bundle against the target and change nothing. It SHALL return a plan listing every model and report with its target name or path and an action of `create`, `update` or `unchanged`, the folders to create, each source key's binding, the problems that would stop the import, warnings, and a plan id.

#### Scenario: Preview changes nothing
- **WHEN** an admin previews a bundle with a new model and an edited report
- **THEN** the plan lists the model as `create` and the report as `update`, and no model, report, folder, version, revision or audit entry is added

#### Scenario: Round trip unchanged
- **WHEN** a bundle exported from this environment is previewed back with no mapping
- **THEN** every item is `unchanged`, including reports with legacy charts

#### Scenario: Malformed bundle
- **WHEN** the uploaded text is not JSON, has another `format`, or fails the bundle schema
- **THEN** the preview answers 400 with where the bundle is invalid

#### Scenario: New model warning
- **WHEN** a bundle creates a model
- **THEN** the plan warns that only admins can use it until groups are given access

### Requirement: Validation like a normal save
Preview and import SHALL check each model and report with the same rules as saving it in QuackUI, against the mapped sources and the target's other definitions, and report every failure as a problem naming the item rather than stopping at the first. A report whose bundled model has problems SHALL get a problem saying so.

#### Scenario: Missing column in target
- **WHEN** a bundled model uses a column the mapped target source doesn't have
- **THEN** the plan has a problem on that model, and import is refused

#### Scenario: Unknown field in report
- **WHEN** a bundled report uses a measure its model in the bundle doesn't define
- **THEN** the plan has a problem on that report

#### Scenario: Alias change
- **WHEN** a bundled model binds an existing target model's source under a different alias
- **THEN** the plan has a problem that aliases can't change

#### Scenario: Row security decision needed
- **WHEN** applying a bundled model would need a row security confirmation or overlap acknowledgement
- **THEN** the plan has a problem on that model saying to make that change in QuackUI first

#### Scenario: Column protection conflict
- **WHEN** a bundled model would break a column protection in the target
- **THEN** the plan has a problem on that model, and the other items are still checked

#### Scenario: Model with problems
- **WHEN** a bundled model has a problem and a bundled report uses it
- **THEN** the report has a problem saying its model has problems

### Requirement: Source mapping
An import SHALL bind every source key in the bundle to a source in the target. A source map in the request SHALL bind a key to a target source id. A key without an entry SHALL bind to the target source of the same kind with the same data path, the same Postgres name ignoring case, or the only upload with that file name. When several target sources share that kind and name, a key without an entry SHALL bind to the source an export from the target would give that key (`#2`, `#3` in the order of the models' names). A key bound to nothing, to an unknown source or to a source that isn't ready SHALL be a problem.

#### Scenario: Default match
- **WHEN** a bundle uses `data:sales.duckdb` and the target has a ready data source at `sales.duckdb`
- **THEN** the preview binds the key to it without a source map

#### Scenario: Mapped to another source
- **WHEN** the source map binds `postgres:warehouse` to the target's Postgres source "warehouse-prod"
- **THEN** the model's alias is bound to "warehouse-prod"

#### Scenario: Same-named uploads round-trip
- **WHEN** a bundle exported from the target has `uploads:q3.csv` and `uploads:q3.csv#2` and is previewed back without a source map
- **THEN** each key binds to the upload it was exported from

#### Scenario: Unbound source
- **WHEN** a key has no map entry and no single matching source in the target
- **THEN** the plan has a problem naming the key

#### Scenario: Source not ready
- **WHEN** a key binds to a source that is missing, pending or in error
- **THEN** the plan has a problem naming the key and the source

### Requirement: Folder mapping
An import SHALL place each report, and resolve each drill-through target, at its bundled folder path after a folder map in the request rewrites it. Each folder map entry SHALL replace a non-empty leading path prefix with a non-empty path, matched whole folder names at a time, ignoring case; the longest matching prefix SHALL win. Folders that don't exist SHALL be created by the import. A path deeper than folders may go SHALL be a problem.

#### Scenario: Prefix mapped
- **WHEN** the folder map has `/Shared/Finance` → `/Shared/Finance (staging)` and a report is in `/Shared/Finance/Monthly`
- **THEN** the plan places it in `/Shared/Finance (staging)/Monthly`

#### Scenario: Longest prefix wins
- **WHEN** the folder map has `/Shared` → `/Staging` and `/Shared/Finance` → `/Finance`, and a report is in `/Shared/Finance`
- **THEN** the plan places it in `/Finance`

#### Scenario: Whole names only
- **WHEN** the folder map has `/Shared/Fin` → `/Shared/X` and a report is in `/Shared/Finance`
- **THEN** the report stays in `/Shared/Finance`

#### Scenario: Ignoring case
- **WHEN** the folder map has `/shared/finance` → `/Staging` and a report is in `/Shared/Finance`
- **THEN** the plan places it in `/Staging`

#### Scenario: Missing folder created
- **WHEN** a report's mapped folder doesn't exist in the target
- **THEN** the plan says the folder will be created, and the import creates it

#### Scenario: Too deep
- **WHEN** a mapped path is deeper than ten folders
- **THEN** the plan has a problem on the report

### Requirement: Matching existing items
An import SHALL update the target model with the bundled model's name, ignoring case, and otherwise create it. It SHALL update the target report in the same mapped folder, on the same model, with the same name, all ignoring case, and otherwise create it. Two bundled models with one name, or two reports with one folder, model and name after mapping, SHALL be a problem.

#### Scenario: Existing model updated
- **WHEN** the target has a model "Sales" and the bundle's "Sales" has a new measure
- **THEN** the plan lists "Sales" as `update`

#### Scenario: Duplicate after mapping
- **WHEN** two bundled reports named "Monthly" on the same model map to the same folder
- **THEN** the plan has a problem naming both

#### Scenario: Report on a target model
- **WHEN** a bundled report names model "Sales", which is not in the bundle but exists in the target
- **THEN** the report is checked against the target's "Sales"

### Requirement: References resolved on import
A bundled report's model SHALL be a model in the bundle or in the target. A drill-through target SHALL be a report in the bundle or in the target, after folder mapping, and not the report itself. An unresolved reference SHALL be a problem.

#### Scenario: Drill-through into the bundle
- **WHEN** two new reports in a bundle drill through to each other
- **THEN** the import creates both and each drill-through points at the other's new id

#### Scenario: Dangling drill-through
- **WHEN** a report drills through to a report that is neither in the bundle nor in the target
- **THEN** the plan has a problem on that report

#### Scenario: Unknown model
- **WHEN** a report names a model that is neither in the bundle nor in the target
- **THEN** the plan has a problem on that report

### Requirement: Charts kept as bundled
An import SHALL save charts exactly as bundled and SHALL NOT add chart settings that the bundle leaves out.

#### Scenario: Legacy chart
- **WHEN** a bundle creates a report with a chart that has no chart settings
- **THEN** the created chart has no chart settings and shows as Legacy

### Requirement: Tags on import
An import SHALL set each report's tags to the bundled tags. A change of tags alone SHALL NOT add a report revision.

#### Scenario: Tags changed
- **WHEN** a bundle changes only the tags of an existing report
- **THEN** the plan lists it as `update`, and after the import it has the new tags and the same revision

### Requirement: Images on import
Image blocks SHALL import without a picture. When a report is updated, an image block with the same block id as an image block in the target SHALL keep the target's picture. A new image block, or one with no match, SHALL be empty and the plan SHALL warn about it.

#### Scenario: Picture kept
- **WHEN** a bundle updates a report whose image block exists in the target with a picture
- **THEN** after the import the block still shows that picture

#### Scenario: New image block
- **WHEN** a bundled report has an image block the target doesn't have
- **THEN** the plan warns that the image must be uploaded, and the import creates the block empty

### Requirement: Apply an import
Applying an import SHALL require the plan id from its preview, and SHALL be refused with 409 if the plan computed now differs in any item, action, binding, folder, problem, or target version, revision, tags or source fingerprint. It SHALL refuse with 400 and change nothing if the plan has problems. Otherwise it SHALL create folders, models and reports in one transaction, and change nothing if any step fails.

#### Scenario: Applied
- **WHEN** an admin applies a previewed bundle with no problems
- **THEN** every `create` and `update` item is saved, `unchanged` items are left as they are, and the response lists each item with its action and id

#### Scenario: Target changed since preview
- **WHEN** someone saves one of the bundled reports, or changes its tags, between the preview and the import
- **THEN** the import answers 409 and changes nothing

#### Scenario: Problems refused
- **WHEN** an import is applied for a plan with problems
- **THEN** it answers 400 and changes nothing

#### Scenario: One failure, nothing saved
- **WHEN** the last report in an import fails to save
- **THEN** none of the bundle's models, reports or folders are saved

### Requirement: Imported changes are normal changes
An imported model update SHALL add a model version, and an imported change to a report's name, description or definition SHALL add a report revision, as a save in QuackUI does. Items absent from the bundle SHALL NOT change.

#### Scenario: Version history
- **WHEN** an import updates model "Sales" at version 3
- **THEN** "Sales" is at version 4 and version 3 is still in its history

#### Scenario: Nothing deleted
- **WHEN** the target has a report that isn't in the bundle
- **THEN** the import leaves it as it is

### Requirement: Definitions page
Admins SHALL have a Definitions page at `/admin/definitions`. It SHALL let them choose models and shared reports, shown with their folder paths, and download the bundle; and upload a bundle, edit the source and folder maps, preview the plan with its problems and warnings, and import it when the current preview has no problems. Changing the bundle or a map SHALL need a new preview before importing.

#### Scenario: Export from the page
- **WHEN** an admin ticks a model and a report and selects Download
- **THEN** the browser downloads `quackui-definitions.json`

#### Scenario: Import from the page
- **WHEN** an admin uploads a bundle, picks a target source for an unmatched key and selects Preview
- **THEN** the page shows each item's action, and Import is enabled only when there are no problems

#### Scenario: Map edited after preview
- **WHEN** an admin changes a folder map entry after previewing
- **THEN** Import is disabled until they preview again

#### Scenario: Changed since preview
- **WHEN** Import answers that the target changed since the preview
- **THEN** the page says so and asks for a new preview
