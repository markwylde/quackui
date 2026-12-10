# row-level-security Specification

## Purpose

Limits which rows of a model's data each user can see, with rules per group that the server applies to every way of reading that model.

## Requirements

### Requirement: Row rules
Rules SHALL use only dimensions on the model's tables, never fields supplied by a query or report. Admins SHALL be able to turn row security on or off per model and give each group at most one rule on it: either **unrestricted**, or 1–10 conditions, each a model dimension with either 1–1,000 allowed values that fit its kind or a user attribute of the same kind. A row SHALL match a rule when it matches every condition by equality with a listed value or one of the user's values of the attribute. Empty values SHALL NOT match. Only admins SHALL read or change rules.

#### Scenario: Group rule
- **WHEN** an admin gives "UK Sales" the condition Country is one of "UK"
- **THEN** a member's sales total equals the total for UK rows, and rows with no country are excluded

#### Scenario: Non-admin reads rules
- **WHEN** an editor requests a model's row rules
- **THEN** the API answers 403

#### Scenario: Attribute rule
- **WHEN** an admin gives Everyone the condition Country is one of the user's "Region"
- **THEN** a user with Region "UK" and "France" sees UK and France rows, and one with "Spain" sees only Spain rows

#### Scenario: Kinds differ
- **WHEN** a condition pairs a text dimension with a number attribute, names an unknown attribute, or mixes values, an attribute or unrestricted
- **THEN** the save is refused with 400

### Requirement: Effective row filter
With row security off, every user with model use SHALL be unrestricted. With it on, admins SHALL be unrestricted, as SHALL members of any group with an unrestricted rule. Others SHALL see rows matching **any** of their groups' rules. A user with no applicable rule SHALL see no rows. A rule on Everyone SHALL apply to every user. A rule with a condition on an attribute the user has no usable values of SHALL NOT be applicable to them. Rule, membership or attribute value changes SHALL apply from the next request.

#### Scenario: Union
- **WHEN** a user is in groups allowing Country "UK" and Channel "Online" respectively
- **THEN** they see rows that are UK or Online, each counted once

#### Scenario: No rule
- **WHEN** row security is on and none of a user's groups has a rule
- **THEN** their queries succeed with no matching rows, and the report says no data is available to them

#### Scenario: Measures only
- **WHEN** a user with no applicable rule queries only measures, such as a row count
- **THEN** the result has zero rows, not a row holding zero or empty values

#### Scenario: Roles do not bypass
- **WHEN** an editor with no applicable rule queries a secured model
- **THEN** they see no rows

#### Scenario: No attribute value
- **WHEN** a user's only rule uses an attribute they have no value of
- **THEN** they see no rows, open reference data included

#### Scenario: One of several rules
- **WHEN** a user's first rule uses an attribute they have no value of and their second allows Channel "Online"
- **THEN** they see Online rows only

#### Scenario: One of several conditions
- **WHEN** a rule has a fixed condition and one on an attribute the user has no value of
- **THEN** the rule gives the user no rows, rather than those of its fixed condition

#### Scenario: Value changed
- **WHEN** an admin changes a user's Region from "UK" to "France"
- **THEN** their next query returns France rows, not a cached UK result

### Requirement: Enforcement on every path
The server SHALL apply the effective row filter to every read of a model's data: queries, batches, detail rows, filter and prompt value lists, drill, totals, refresh, runs, exports, browser commands and MCP tools. No request field SHALL disable, replace or widen it. It SHALL apply before aggregation, to every part of a query, in addition to report and block filters.

#### Scenario: Value picker
- **WHEN** a UK-restricted user opens the Country value list
- **THEN** only "UK" is offered

#### Scenario: Filter cannot widen
- **WHEN** that user queries with Country is "France"
- **THEN** the result has no matching rows

#### Scenario: Totals and latest values
- **WHEN** that user views crosstab totals and a stock-level measure without its date
- **THEN** totals cover only UK rows, and the latest date is chosen among UK rows

#### Scenario: Detail rows
- **WHEN** that user opens the detail rows behind a grand total
- **THEN** only UK rows are listed

#### Scenario: MCP query
- **WHEN** that user queries through the MCP `query_model` tool
- **THEN** only UK rows are returned

### Requirement: Fail closed
For a rule-limited user, a query SHALL be refused with 403 `row_security_unreachable`, running nothing, when any fact it reads cannot reach, through the model's joins, every dimension in the user's applicable rules. A query of dimensions only SHALL be answered from rows connected to every rule dimension, or else refused likewise unless it qualifies as open reference data. The error SHALL NOT include rule values. In a batch, a refusal SHALL fail only its own query.

#### Scenario: Unconnected fact
- **WHEN** a restricted user queries Sales with Inventory, and Inventory cannot reach the rule's dimension
- **THEN** the whole query is refused, while a Sales-only query succeeds

#### Scenario: One rule cannot be applied
- **WHEN** a user's two rules use different dimensions and a fact reaches only one
- **THEN** the query is refused rather than filtered by the reachable rule alone

#### Scenario: Refresh a report
- **WHEN** a restricted user chooses Refresh Data on a report with one answerable block and one refused block
- **THEN** the answerable block refreshes and the other shows its refusal

#### Scenario: Distinct count through a fact
- **WHEN** a restricted user asks for a distinct count of a customer column, and customers reach the rule dimension only through Sales
- **THEN** customers in permitted sales rows are counted rather than the query being refused

### Requirement: Open reference tables
Admins SHALL be able to mark a non-fact table of a secured model as **open reference data**. A dimensions-only query that cannot be connected to the rule dimensions SHALL be answered unfiltered, for users who have at least one rule, only if every table the executed query reads is open, including its starting table, connecting tables and tables behind dependent fields. The mark SHALL NOT affect a query with a measure. Users with no applicable rule SHALL still see no rows.

#### Scenario: Unrelated lookup
- **WHEN** an admin marks an unconnected Promotion table open and a restricted user lists promotion names
- **THEN** all names are listed, while measures by promotion remain filtered

#### Scenario: Open fields joined through a closed table
- **WHEN** two requested fields are on open tables that can only be combined through a table that is not open
- **THEN** the query is not answered unfiltered, and no pairing of their values is revealed

### Requirement: Rules stay valid
A model save that removes a rule dimension SHALL be refused with 409 `row_rule_conflict`, naming the affected groups, until the rules no longer use it. A save that changes the table, column or kind behind a rule dimension SHALL be refused likewise unless the admin confirms that the rules apply to the new column. A new kind that differs from a condition's attribute SHALL be refused even then. If a rule cannot be applied at query time, users limited by rules SHALL be refused.

#### Scenario: Remove a rule dimension
- **WHEN** an admin saves a version without the Country dimension while a rule uses it
- **THEN** the save is refused and names the affected groups

#### Scenario: Delete a group
- **WHEN** an admin deletes a group that has row rules
- **THEN** the confirmation says so, and former members gain no rows from the deletion

#### Scenario: Kind no longer matches the attribute
- **WHEN** an admin saves and confirms a version in which a rule's text dimension becomes a number while the rule uses a text attribute
- **THEN** the save is refused and names the group

### Requirement: Overlapping models
Models overlap when they read a table with the same source, schema and name. An overlap between a secured model and an unsecured model that any group can use SHALL need an admin's acknowledgement. Enabling security, granting use or saving a model version that would create an unacknowledged overlap SHALL be refused with 409 `row_security_overlap`, listing models and tables, unless the request acknowledges that list. Who acknowledged and when SHALL be recorded and shown on both models.

#### Scenario: Securing a model with an open twin
- **WHEN** an admin enables security on a model whose sales table Everyone can also query through another unsecured model
- **THEN** the change is refused and lists that model and table until the admin acknowledges the overlap

#### Scenario: Later grant
- **WHEN** an admin grants a group use of an unsecured model that shares a table with a secured one
- **THEN** the grant is refused until the overlap is acknowledged

#### Scenario: New shared table
- **WHEN** an admin saves a version that adds another shared table to an acknowledged pair
- **THEN** the save needs a new acknowledgement

### Requirement: Rows of a run
A run SHALL read data with the effective row filter of the user it executes as (its manual starter, or the schedule owner recorded when it fired), evaluated when execution starts and used for the whole run. The run SHALL record that user's access key for the model version used. An eligible owner with no applicable rule SHALL produce a run with no matching rows.

#### Scenario: Scheduled as owner
- **WHEN** a UK-restricted editor owns a schedule
- **THEN** its runs hold only UK data, whoever created the report

#### Scenario: Ownership changes
- **WHEN** an admin saves that schedule
- **THEN** the save dialog warns that runs will use the saver's data access, and later runs are unrestricted

#### Scenario: Owner's attribute
- **WHEN** the owner of a schedule with an attribute rule is given another value after the run is queued and before it starts
- **THEN** the run reads the rows of the new value

### Requirement: Access key
Two access keys for a model SHALL be equal only when the effective row filter, the model's row security policy revision, and its source bindings, tables, joins and rule dimension bindings are all the same. The key SHALL also cover the user's column access, and every change to the protections of a source any version of the model has used SHALL change it. Every change to its row security settings, rules or open tables SHALL change the revision. While a model's row security and its sources' protections have never been changed, its key SHALL be one constant. Where equality cannot be established, access SHALL be denied.

#### Scenario: Join repointed
- **WHEN** a secured model's country join is changed from billing to shipping country while a user's rule still reads Country is "UK"
- **THEN** their access key changes, and they can no longer read data of runs made before the change

#### Scenario: Turned off again
- **WHEN** row security is enabled on a model and later turned off
- **THEN** data of runs recorded before it was turned off is readable only by admins

#### Scenario: Column grant changed
- **WHEN** a group's grant on a protected column of the model's source changes
- **THEN** non-admins' access keys for the model change

#### Scenario: Attribute value changed
- **WHEN** a change of a user's values changes their effective row filter
- **THEN** their access key changes, they can no longer read data of their earlier runs, and other users' keys are unchanged

#### Scenario: Value restored
- **WHEN** a user's earlier value is restored and no rule or model changed meanwhile
- **THEN** they can again read data of runs made with it

#### Scenario: Same values
- **WHEN** two users in the same groups have the same values of every attribute their rules use, in any order
- **THEN** their access keys are equal

#### Scenario: Unused attribute
- **WHEN** a user's values of an attribute none of their rules use change
- **THEN** their access key is unchanged

### Requirement: Run data access
Run data SHALL be available only to a user who can view the report, can use the model and either is an admin or holds a current access key equal to the run's. Run data is results, row counts, SQL, parameters, block outcomes, error text, the log and anything derived from results. This SHALL govern every response and feature that carries it, including lists, details, results, cancel responses and browser commands, whatever other requirements say they show.

#### Scenario: Different scope
- **WHEN** a France-restricted user opens a run made with the UK filter
- **THEN** only its status, failure code, times, trigger, people, schedule name and prompt answers are returned, and the notice offers Run now

#### Scenario: Same scope
- **WHEN** another member of the same single group opens it, with no change to rules or model since
- **THEN** they see the full results

#### Scenario: Cancel another scope's run
- **WHEN** an editor with a different access key cancels a running run
- **THEN** it is cancelled, and the response carries no run data

#### Scenario: Rules changed later
- **WHEN** a user's rules change after their run
- **THEN** they can no longer read that run's data

#### Scenario: History before row security
- **WHEN** row security is turned on for a model with earlier runs
- **THEN** restricted users cannot read those runs' data

#### Scenario: Model use removed
- **WHEN** a user keeps folder view but loses use of the report's model
- **THEN** the run answers 404 like any hidden item

### Requirement: Row security administration
The model document SHALL give admins a **Row security** editor with the on/off switch, rules per group, open reference tables, acknowledged and pending overlaps, and **Preview as user**, which shows that user's effective filter and the attributes whose missing values make a rule not applicable to them. It SHALL warn about facts that cannot reach a rule dimension and confirm turning security on or off. Users who are not unrestricted SHALL be told whether the data shown is limited or none is available to them. Browser commands SHALL offer the same operations to admins.

#### Scenario: Warning
- **WHEN** an admin adds a rule on a dimension that Inventory cannot reach
- **THEN** the editor warns that queries on Inventory will be refused for users with that rule

#### Scenario: Empty because of a report filter
- **WHEN** a UK-restricted user's report filter matches no rows
- **THEN** the report says data is limited, not that none is available to them

#### Scenario: Preview a user without a value
- **WHEN** an admin previews a user who has no value of an attribute in one of their rules
- **THEN** the preview names that attribute
