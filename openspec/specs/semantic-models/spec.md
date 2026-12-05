# semantic-models Specification

## Purpose
Defines Models: the semantic layer over one or more sources (facts, dimensions, measures, joins and hierarchies) that reports are built from. Models are drafted automatically with stated confidence, reviewed by a person, and versioned.

## Requirements

### Requirement: Model sources and aliases
A model SHALL have a unique name, an optional description, and one or more sources, each under an alias. Aliases SHALL be unique, lowercase identifiers within the model. By default an alias SHALL be the source's file name normalised to such an identifier, with a numeric suffix added on collision. A source kept between versions SHALL keep its alias. Sources MAY be added or removed in a new version.

#### Scenario: Alias normalised
- **WHEN** an admin drafts a model from sources named `Sales 2024.duckdb` and `sales-2024.duckdb`
- **THEN** their default aliases are `sales_2024` and `sales_2024_2`

#### Scenario: Alias rename rejected
- **WHEN** an admin saves a new version that changes the alias of a source the previous version used
- **THEN** the save is rejected with 400

#### Scenario: Multi-source model
- **WHEN** an admin creates a model from the retail and web analytics sources
- **THEN** the model lists both sources under aliases `retail` and `web_analytics`, and joins may connect tables across them

### Requirement: Model definition contents
A model definition SHALL consist of tables (role `fact`, `dimension` or `ignored`), dimensions, measures, joins and hierarchies. Every item SHALL have a stable id that survives relabelling.

#### Scenario: Relabel keeps id
- **WHEN** an admin renames the measure "Quantity" to "Units sold" and saves
- **THEN** the measure keeps the same id in the new version

### Requirement: Dimension and measure shape
A dimension SHALL name a table column and a kind: `text`, `number`, `date` or `boolean`. A measure SHALL name a table column, or a row count, with an aggregation (`sum`, `avg`, `min`, `max`, `count` or `count_distinct`) and an additivity: `additive`, `semi_additive` over a date dimension, or `non_additive`. A dimension or measure MAY have a default value format. Joins SHALL be many-to-one relationships to dimension tables, possibly across sources. Hierarchies SHALL list dimensions from coarse to fine.

#### Scenario: Invalid aggregation rejected
- **WHEN** a save includes a measure with aggregation `median`
- **THEN** the save is rejected with 400

#### Scenario: Invalid default format rejected
- **WHEN** a save includes a measure whose default format is a Custom pattern `0 units`
- **THEN** the save is rejected with 400

### Requirement: Inference with confidence
When a model is drafted, the system SHALL propose table roles, dimensions, measures, joins and hierarchies using only the sources' catalogs and statistics. Each proposed item SHALL be marked `sure` or `unsure`, with a short reason a person can read. The same catalogs SHALL always produce the same draft.

#### Scenario: Deterministic draft
- **WHEN** the same sources are drafted twice without changes
- **THEN** both drafts are identical

### Requirement: Join and table-role inference

Declared foreign keys SHALL yield sure relationships. Compatible same-name column matches to keys SHALL yield unsure relationships. A table with outgoing relationships SHALL be a fact if it has numeric non-key columns or no incoming relationships. Tables with only incoming relationships SHALL be dimensions. Isolated tables SHALL follow the standalone reporting table rules. Only relationships targeting a dimension SHALL become joins.

#### Scenario: Retail draft
- **WHEN** an admin drafts a model from the retail sample
- **THEN** `sales`, `returns` and `inventory_snapshots` are `sure` facts
- **THEN** `dim_*` tables are `sure` dimensions
- **THEN** every declared foreign key to a `dim_*` table is a `sure` join
- **THEN** `returns.sales_line_id` is a dimension of `returns`, not a join to `sales`

#### Scenario: Undeclared cross-source joins
- **WHEN** a draft is produced from the retail and web analytics sources together
- **THEN** `sessions` joins the retail customer and date dimensions, and `page_events` joins the retail product dimension, all matched by name and marked `unsure`
- **THEN** `sessions` and `page_events` are facts, and `page_events.session_id` is a dimension rather than a join

### Requirement: Measure and dimension inference
In fact tables, numeric non-key columns SHALL become `sum` measures. Numeric columns whose names indicate prices, rates, ratios, percentages or averages SHALL become `avg` measures marked `unsure`. Numeric columns whose names indicate years, codes, postal codes or identifiers SHALL become dimensions, not measures. Measures on snapshot-style facts SHALL be proposed as `semi_additive` over the fact's date dimension, marked `unsure`. Every fact SHALL get a `sure` count-of-rows measure. Each single-column join from a fact to a non-calendar dimension table with at least 100 rows SHALL also propose a `sure`, `non_additive` `count_distinct` measure on the fact's join column.

#### Scenario: Edge cases flagged
- **WHEN** the retail draft is produced
- **THEN** `dim_date.year`, `dim_store.opened_year`, `dim_customer.birth_year` and `dim_customer.postal_code` are dimensions, not measures
- **THEN** `sales.unit_price` and `dim_product.list_price` are `avg` measures with `non_additive` additivity, marked `unsure`
- **THEN** `inventory_snapshots.on_hand_qty` is a `semi_additive` measure over `dim_date.full_date`, marked `unsure`, and the snapshot row count is a `sure` additive count

### Requirement: Hierarchy inference
A calendar hierarchy (year > quarter > month > date) SHALL be proposed for tables with those columns, with its periodic levels qualified by their ancestors. Other name chains (category > subcategory > item, country > region > city > item) SHALL be proposed only when the data shows each level, qualified by the parent's ancestors, maps to exactly one parent.

#### Scenario: Hierarchies proposed
- **WHEN** the retail draft is produced
- **THEN** it proposes date (year > quarter > month > full date), product (category > subcategory > product name) and store (country > region > city > store name) hierarchies

### Requirement: Review before saving
The create and edit screens SHALL list `unsure` items first, each with its reason. A person SHALL be able to accept, change or remove any item and add items the draft missed. A model SHALL NOT be saved while any `unsure` item has not been reviewed (accepted, changed or removed). The API SHALL enforce this, as well as the screens.

#### Scenario: Unreviewed item blocks save
- **WHEN** an admin tries to save a draft with an unreviewed `unsure` join
- **THEN** saving is refused and the screen points to the unreviewed item

#### Scenario: Fix a guess
- **WHEN** an admin changes `sales.unit_price` from an `avg` measure to a dimension and saves
- **THEN** the saved model has `unit_price` as a dimension

### Requirement: Validation
Saving a model SHALL be rejected with 400 and a list of problems when its references are broken or its joins are unsafe:
- a referenced source, table, column or hierarchy level is missing from the current catalogs;
- a measure sums or averages a non-numeric column;
- the model has no measures;
- a join is unsafe, as defined in "Join safety".

#### Scenario: Missing column
- **WHEN** a save references a column that is not in the source's catalog
- **THEN** the save is rejected with a problem naming the column

### Requirement: Join safety
A join SHALL be accepted only when it connects compatible column types to a dimension table, and its target columns are a primary key, a unique key or verified unique. Joins SHALL NOT form cycles, and no table SHALL reach the same dimension table by two different paths.

#### Scenario: Join target not unique
- **WHEN** a save adds a join from `sales.customer_id` to `dim_customer.city`
- **THEN** the save is rejected because the target is not unique

#### Scenario: Ambiguous join path
- **WHEN** a save would give `sales` two join paths to `dim_date`
- **THEN** the save is rejected with a problem naming both paths

### Requirement: Versioning
Each successful save SHALL create a new immutable version, numbered from 1 and increasing. The version records the definition, the author, the time, and each source's alias, identity and schema fingerprint at save time. Saving SHALL require every source to be `ready`. A save based on an outdated version SHALL be rejected with 409. Previous versions SHALL remain readable. The model's current definition SHALL be its latest version.

#### Scenario: Edit creates a version
- **WHEN** an admin edits a version-1 model and saves
- **THEN** the model is at version 2, and version 1 is still readable and unchanged, with its original sources

#### Scenario: Concurrent edits
- **WHEN** two admins edit version 1 of a model and both save
- **THEN** one save creates version 2 and the other is rejected with 409

#### Scenario: Source not ready
- **WHEN** an admin saves a model whose source is `missing`
- **THEN** the save is rejected with a problem naming the source

#### Scenario: Version history
- **WHEN** a user opens a model's history
- **THEN** they see every version with its number, author and time

### Requirement: Needs review on source change
A model SHALL show status `needs_review` while any of its sources:
- has a schema fingerprint different from the one recorded in the model's latest version; or
- is `missing` or in `error`.

The model SHALL show which sources changed and which model items reference tables or columns that no longer exist. Saving a new valid version against the current catalogs SHALL return the model to `ok`.

#### Scenario: Column dropped
- **WHEN** a column used by a model's measure is dropped from its source and the source is rescanned
- **THEN** the model shows `needs_review` and lists that measure as broken

#### Scenario: Data-only change
- **WHEN** only rows change in a model's source
- **THEN** the model stays `ok`

#### Scenario: Review resolves
- **WHEN** an admin removes the broken measure and saves
- **THEN** the model is at a new version with status `ok`

### Requirement: Model access by role
Users SHALL list and read (any version's definition and field tree) only models they have use of; admins SHALL have use of all. Other model ids SHALL answer 404. Only admins SHALL be able to create, edit, rename, delete or grant use of models. The reports listed for a model SHALL be only those the caller can view. Deleting a model SHALL also delete its versions. Deleting a model that reports use SHALL be refused with 409 `model_in_use`, stating how many reports use it.

#### Scenario: Editor reads a model
- **WHEN** an editor with use of a model opens it
- **THEN** they see its field tree and versions but no Edit or Delete actions, and edit requests return 403

#### Scenario: Editor without use
- **WHEN** an editor without use requests a model
- **THEN** the API answers 404

#### Scenario: Model used by reports
- **WHEN** an admin deletes a model that two reports use
- **THEN** the API answers 409 `model_in_use` saying 2 reports use it, and the model and reports are unchanged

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

### Requirement: Draft review document
The draft and edit document SHALL list items with filters for To check, All, Joins, Measures and Dimensions, To check first. Each unsure item SHALL show its reason and Accept, Change and Remove. Next to check (F8) SHALL select the next unreviewed item. Selecting an item SHALL show its properties in the Properties pane and a contextual tab for its kind. The status bar SHALL show how many items remain to check.

#### Scenario: Next to check
- **WHEN** an admin with three unreviewed items accepts the selected one and presses F8
- **THEN** the next unreviewed item is selected and the status bar says 2 to check

### Requirement: Model calculations
Admins SHALL be able to add, edit and remove calculations in a model draft. Calculations SHALL be saved and versioned with the model, keep their ids across versions, and appear in the field tree marked as calculated. Saving SHALL reject invalid or broken calculations with problems naming each one. Others MAY see a model calculation's formula but not change it. Existing models SHALL read as having none.

#### Scenario: Referenced measure removed
- **WHEN** an admin removes a measure that a calculation uses and saves
- **THEN** the save is rejected naming the calculation and the missing measure

### Requirement: Calculations survive source changes
Re-inference and merging of concurrent model edits SHALL preserve calculations and their ids. A calculation broken by a source or field change SHALL be flagged for repair, and SHALL not be removed automatically.

#### Scenario: Column renamed
- **WHEN** a column is renamed and the admin rebinds the existing field to the new column
- **THEN** calculations using that field are valid again without editing their formulas

### Requirement: Calculation write protection
A client that does not declare support for calculations SHALL not be able to save a model that has them or adds them. The API SHALL answer 409 `unsupported_write_features` and leave the model unchanged.

#### Scenario: Outdated model editor
- **WHEN** a model editor loaded before this feature saves a model that has calculations
- **THEN** the save is refused and the calculations remain

### Requirement: Default formats
Admins SHALL be able to set or clear the default format of a dimension or measure in the model editor, with the same choices as a report column: number formats for measures and number dimensions, date formats for date dimensions and date measures, and none for text and boolean dimensions. Defaults SHALL be versioned with the model and kept through refresh and merging of concurrent edits.

#### Scenario: Set a default
- **WHEN** an admin sets Net amount's default format to Currency GBP and saves
- **THEN** the new model version has it, and reports showing Net amount without their own format show `£` values

#### Scenario: Refresh keeps defaults
- **WHEN** a model with a Currency default on Net amount is refreshed from its source
- **THEN** Net amount keeps its default format

### Requirement: Default format fits the dimension
A dimension whose default format does not fit its kind SHALL be a validation problem that blocks saving, and changing a dimension's kind in the editor SHALL clear a default that no longer fits.

#### Scenario: Kind change clears a date default
- **WHEN** an admin changes a date dimension with the default Month to `text`
- **THEN** its default format is cleared

#### Scenario: Mismatched default rejected
- **WHEN** a save includes a text dimension with the default Currency USD
- **THEN** the save is rejected with a problem naming the dimension

### Requirement: Default format write protection
A client that does not declare support for value formats SHALL not be able to save a model that has default formats. The API SHALL answer 409 `unsupported_write_features` and leave the model unchanged.

#### Scenario: Outdated model editor
- **WHEN** a model editor loaded before this feature saves a model whose measures have default formats
- **THEN** the save is refused and the defaults remain

### Requirement: Inference for standalone reporting tables

An isolated table SHALL be proposed as a fact when it has a numeric measure candidate and its name or column pattern indicates transactions or events. Otherwise it SHALL default to a dimension. Both roles SHALL be unsure with a reason. IDs and calendar attributes SHALL remain dimensions. Recognizable field groups SHALL receive folder proposals and other fields SHALL use the table folder. Qualifying columns SHALL receive hierarchy proposals under the existing confidence rules.

#### Scenario: Wide sales table

- **WHEN** an admin drafts a model from a flat `sales_flat` table containing `sale_date`, `customer_id`, `customer_segment`, `store_country`, `net_amount` and `unit_price` with no foreign keys
- **THEN** the draft proposes an unsure fact with a row count, summed net amount and average unit price
- **AND** the ID remains a dimension and the fields appear in proposed folders such as Customer and Store
- **AND** the draft has no joins

#### Scenario: Ambiguous lookup table

- **WHEN** a standalone lookup table has numeric codes and attributes with no evidence of transactions or events
- **THEN** inference proposes an unsure dimension role, keeps the codes and attributes as dimensions, and explains that it found no transaction or event evidence

#### Scenario: Flat-table hierarchy

- **WHEN** a flat table has sale-year, quarter, month and date columns and a product category chain supported by the catalog statistics
- **THEN** the draft proposes a qualified calendar hierarchy and the supported product drill-down

#### Scenario: Customer and store geographies on one fact

- **WHEN** a flat table has customer and store country, region, city and name columns, repeated city names across regions, and an unrelated unprefixed city
- **THEN** inference proposes each geography chain supported by its own scoped dependency evidence, qualifying repeated levels by their ancestors
- **AND** a failed dependency in the store chain suppresses that chain while the supported customer chain remains intact

### Requirement: Re-infer an edited model draft

Both the unsaved first draft and the saved-model editor SHALL let an admin run **Re-infer changes** against the latest ready catalogs for its draft bindings. It SHALL propose additions and flag broken references in an unsaved review. It SHALL preserve existing properties, user edits, and stable IDs. It SHALL discard a response if the editor has closed or the draft, bindings, or saved base version changed while it was in flight.

#### Scenario: Add columns beside custom fields

- **WHEN** an admin re-infers after a source rescan discovers a new field in a table that already has a relabeled measure and a custom folder
- **THEN** the draft proposes the new field and retains the measure's ID, label and folder, along with edits already made in the editor

#### Scenario: Manual changes and generated IDs

- **WHEN** an admin changes an inferred Sum measure to Average while retaining its ID, converts another measure to a dimension, or removes an inferred join
- **THEN** re-inference retains those choices without reviving a replaced item or assigning its ID to another field
- **AND** an inferred hierarchy that uses a manually added dimension refers to that dimension's existing ID

#### Scenario: A referenced column has been removed

- **WHEN** an admin re-infers after a column used by an existing measure is dropped
- **THEN** the draft identifies the broken measure and keeps it visible for repair or explicit removal
- **AND** a new valid version requires resolving the broken reference and reviewing uncertain items

#### Scenario: Repair a report field in place

- **WHEN** a dimension or measure references a renamed column and the admin explicitly selects a compatible replacement column on its bound table
- **THEN** the editor updates the reference, retains the published ID, label, folder and compatible settings, and revalidates affected items
- **AND** after save, reports using that ID read the chosen column

#### Scenario: Replacement source has the same physical names

- **WHEN** a different source replaces a binding under the same alias and inference finds the same schema, table and column names
- **THEN** inferred fields from the replacement receive IDs distinct from those published for the original fields, including fields removed in earlier versions
- **AND** a report still referencing a removed field identifies the missing field until explicitly repaired

#### Scenario: Draft changes during a request

- **WHEN** the admin or a browser command changes a field or binding after the request starts
- **THEN** the late response is discarded, the newer edit remains, and the admin can run inference again

#### Scenario: Source unavailable

- **WHEN** an admin attempts to re-infer with a selected source that is pending, missing or in error
- **THEN** the editor identifies that source and retains the current draft

### Requirement: Preserve inference review decisions

QuackUI SHALL record suggestions shown to the admin and remember explicit dismissals across refreshes and saves. An ordinary save SHALL NOT record unshown candidates as reviewed. Unmatched candidates with unknown review history SHALL be selectable proposals outside the draft definition. A selected candidate with uncertain inference SHALL use the existing review queue.

#### Scenario: Legacy model or changed inference rules

- **WHEN** an admin re-infers a legacy model on an unchanged schema, or new inference rules propose a candidate for an existing column
- **THEN** unmatched candidates without recorded history appear as optional choices
- **AND** optional choices do not block saving before selection

#### Scenario: Save without first reviewing an added column

- **WHEN** a column is added and an admin saves an unrelated edit without running inference
- **THEN** a subsequent inference can still offer the column as an addition

#### Scenario: Dismissal survives refresh, save and restoration

- **WHEN** an admin dismisses a proposal and re-infers again, saves and reloads, or re-infers after the same schema item disappears and returns on the same source
- **THEN** the dismissed proposal stays out of the draft unless the admin explicitly restores it

### Requirement: Publish a re-inferred model version

Interactive first saves and version saves SHALL compare the draft’s reviewed source fingerprints with current catalogs. For a version save, QuackUI SHALL separately check that the draft’s base model version is still current. A source or version conflict SHALL reject the save with a distinct explanation and retain the draft. Publication SHALL require the usual inference review and model validation.

#### Scenario: Save after review

- **WHEN** an admin reviews the re-inferred draft and saves it against the same sources
- **THEN** version history gains one version and the current model returns to OK
- **AND** reports using retained fields resolve those same field IDs

#### Scenario: Catalog changes before initial or later save

- **WHEN** a source schema changes after an initial draft or re-inference, even if the draft remains structurally valid
- **THEN** the save returns a source conflict and the editor offers to re-infer using the current catalogs
- **AND** the admin can review and save the refreshed draft with their edits retained

#### Scenario: Recover an edited draft before its first save

- **WHEN** a schema change blocks the first save after an admin relabels a field and dismisses a suggestion
- **THEN** the admin can re-infer directly in that draft, retaining the label, dismissal and field IDs
- **AND** the first successful save publishes version 1 exactly once

#### Scenario: Restore a draft created before fingerprints were recorded

- **WHEN** an existing workspace draft lacks a reviewed fingerprint for a binding
- **THEN** the editor restores its edits and requires explicit current-schema review or applied inference for that binding before interactive save
- **AND** loading the latest catalog alone does not acknowledge it

#### Scenario: A draft is restored or another binding is added

- **WHEN** a source changes and the admin reloads the existing draft or adds another source before saving
- **THEN** the existing binding retains its reviewed fingerprint and the save still detects its drift
- **AND** the admin can acknowledge the changed schema through explicit manual review or apply a fresh inference proposal

#### Scenario: A newer model version is saved

- **WHEN** another admin saves a new version while the current admin is editing
- **THEN** the editor keeps the local draft and offers to apply its edits on top of the latest version or discard them explicitly
- **AND** conflicting edits and inference decisions require a choice before saving and one-sided changes survive

#### Scenario: Concurrent additions overlap

- **WHEN** the reconciled draft has the same field under different IDs or independent fields that share an ID
- **THEN** equivalent fields keep the latest saved ID and distinct fields receive unique IDs
- **AND** local references follow remapped IDs and conflicting field settings require an explicit choice

#### Scenario: Independent sources claim the same alias

- **WHEN** two admins add different sources under the same unused alias and one publishes first
- **THEN** reconciliation preserves the published binding and offers to discard the local addition or give it an unused valid alias
- **AND** retaining it rewrites its local table references, joins, dependent field references and review records so each source keeps its own fields and decisions
