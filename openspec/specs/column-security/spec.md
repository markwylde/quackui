# column-security Specification

## Purpose

Lets admins hide or mask individual source columns per group, enforced on every path to their data.

## Requirements

### Requirement: Protected columns
Admins SHALL be able to protect columns of a source, grant groups **full** or **masked** access to each, change those grants and remove a protection. A protection SHALL apply to every model over that source and to every field that reads the column. Only columns in the source's catalog SHALL be newly protected. Only admins SHALL read or change protections. A change that states the policy revision it was based on SHALL be refused with 409 `stale_revision` when the revision has changed. Each change SHALL be recorded in the audit log with the column and its grants from and to; a request that changes nothing SHALL record nothing.

#### Scenario: Every field of a column
- **WHEN** an admin protects `employees.salary`, which backs a dimension and a Sum measure in one model and an Average in another
- **THEN** all three are hidden from users without a grant

#### Scenario: Non-admin
- **WHEN** an editor requests a source's column security
- **THEN** the API answers 403

### Requirement: Effective column access
Columns that aren't protected SHALL be full for everyone with model use. On a protected column, admins SHALL have full access and other users the highest level granted to any of their groups, Everyone included, or else none, which makes the column **hidden**. Changes to grants, membership or protections SHALL apply from the next request.

#### Scenario: Highest wins
- **WHEN** Everyone has masked and HR has full on `employees.email`
- **THEN** HR members see emails and everyone else sees the field masked

#### Scenario: Role does not bypass
- **WHEN** an editor has no grant on a protected column
- **THEN** it is hidden from them

#### Scenario: Group deleted
- **WHEN** an admin deletes the only group with a grant
- **THEN** its former members lose the column

### Requirement: Hidden fields
A field that reads a hidden column, or depends on one through a calculation or a semi-additive dimension, SHALL be absent for that user from model responses of every version, and a query, filter, sort, partition or formula naming it SHALL get the same answer as for an unknown field. Hierarchies SHALL lose hidden levels. The names of join key columns MAY be returned with joins. Joins and row rules that use the column SHALL keep working and SHALL NOT return its values. SQL shown with a query SHALL NOT include row rules on columns the user lacks in full.

#### Scenario: Guessed id
- **WHEN** a user queries, filters by or lists values of a hidden field by its id, or aggregates it as `<id>~max`
- **THEN** the answer is 400 `invalid_query` with `unknown_field`, as for an id that doesn't exist

#### Scenario: Formula
- **WHEN** a user sends a report calculation over a hidden field
- **THEN** the query is refused, and a model calculation over it is absent from their model

#### Scenario: Join on a hidden key
- **WHEN** a hidden column is a join key
- **THEN** queries across that join still work for the user

#### Scenario: Row rule on a hidden column
- **WHEN** a user's row rule uses a column hidden from them
- **THEN** their rows are still limited by the rule, and the parameters shown with the query do not hold the rule's values

### Requirement: Masked fields
A field that reads a masked column, or depends on one, SHALL stay in the model and in results, with every value empty and its result column marked masked. The column SHALL NOT be read for its values, and aggregates of it, counts included, SHALL be masked. Tables, crosstabs and exports SHALL show masked values as "•••" rather than as blank. A filter on a masked field SHALL be refused with 403 `column_masked`, failing only its own query in a batch.

#### Scenario: Grouped by a masked field
- **WHEN** a user lists a masked email with a sales total
- **THEN** one row shows "•••" and the total over all permitted rows

#### Scenario: Formula over a masked field
- **WHEN** a measure is `[Revenue] - coalesce([Cost], 0)` and Cost is masked for the user
- **THEN** the measure is masked, not equal to Revenue

#### Scenario: Filter probing
- **WHEN** a user filters by Salary greater than 100000, or by a calculation over it, and salary is masked for them
- **THEN** the query is refused with `column_masked`

#### Scenario: Value list
- **WHEN** a user opens the value list of a masked field
- **THEN** no values are offered, and it says the values are masked

### Requirement: Enforcement on every path
The server SHALL apply column access to every read of a model's data: queries, batches, detail rows, value lists, drill, totals, SQL preview, refresh, runs, alerts, deliveries, exports, API tokens, browser commands and MCP tools. No request field SHALL widen it. Cached results SHALL be shared only between users with the same column access. Error messages and details to a user SHALL NOT name fields hidden from them unless the request or report named them.

#### Scenario: Cache
- **WHEN** an admin runs a query that a masked user then repeats
- **THEN** the second result is masked

#### Scenario: Export
- **WHEN** a masked user exports a block with the field to CSV or XLSX
- **THEN** its cells hold "•••"

#### Scenario: Detail rows
- **WHEN** a masked user opens detail rows that list the field
- **THEN** its values are "•••", and the column is never read

#### Scenario: MCP description
- **WHEN** a masked user describes the model through the MCP `describe_model` tool
- **THEN** the masked field and the fields depending on it are not listed

### Requirement: Saved runs and schedules under column security
A run SHALL read columns as the user it executes as, evaluated when execution starts and used for the whole run. A block using a field hidden from that user SHALL fail, and the rest of the run SHALL continue. Run data SHALL be readable only under the access key, which covers column access. Deliveries SHALL carry what the run read, and say when it has masked columns. An alert on a masked measure SHALL be `not_evaluated` with reason `masked`, and saving one SHALL be refused for a saver who does not have the measure in full, as SHALL saving an enabled schedule that keeps one.

#### Scenario: Scheduled as owner
- **WHEN** a schedule's owner has salary masked
- **THEN** its runs and deliveries hold masked salaries, whoever created the report

#### Scenario: Someone else's run
- **WHEN** a user for whom salary is hidden opens a run made by someone with full access
- **THEN** the run's data is withheld

#### Scenario: History before protection
- **WHEN** a column is protected after a run
- **THEN** non-admins can no longer read that run's data

### Requirement: Reports that use protected fields
Saved report definitions SHALL be returned to their viewers unchanged. A block the viewer can't compute SHALL say that its field isn't available to them while the other blocks work. Saving a report SHALL keep references that the stored definition already had, and SHALL refuse references to fields hidden from the saver that the stored definition did not use, as it refuses unknown fields. Duplicating SHALL copy the definition unchanged.

#### Scenario: Mixed report
- **WHEN** a viewer opens a report with one block on a hidden field
- **THEN** that block shows why and the others show data

#### Scenario: Editor without access
- **WHEN** an editor renames a report that uses a field hidden from them
- **THEN** the save succeeds, while using another hidden field is refused

### Requirement: Protections stay valid
Creating or saving a model over a source that has a protection whose column is not in the source's catalog SHALL be refused with 409 `column_protection_conflict`, naming the columns, until an admin removes or replaces the protection.

#### Scenario: Renamed column
- **WHEN** a protected column is renamed in the source and an admin saves a new version of a model over it
- **THEN** the save is refused and names the missing column

### Requirement: Column security administration
The model document SHALL give admins a **Column security** editor listing the columns of the model's tables with the fields that read them, the grants of each group, the other models affected, protections whose column is missing, a warning for a protected column joined to an unprotected one, and **Preview as user**. It SHALL say that views and copies of a column are not traced and that changes hide earlier run data from non-admins. Users whose columns are limited SHALL be told on reports, runs and models. Browser commands SHALL offer the same operations to admins.

#### Scenario: Protect and grant
- **WHEN** an admin protects Email in the editor and gives Everyone masked
- **THEN** a viewer's next request has Email masked

#### Scenario: Join partner
- **WHEN** an admin protects `customers.id`, which `orders.customer_id` joins to
- **THEN** the editor warns that `orders.customer_id` holds the same values
