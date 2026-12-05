# Semantic Models Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
