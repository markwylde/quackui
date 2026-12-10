# aggregate-tables Specification

## Purpose

Let admins keep summaries of a model's large fact tables at a chosen grain and have queries answered from them automatically, only when the result is the same as reading the base rows.

## Requirements

### Requirement: Aggregate definition
An admin SHALL be able to define aggregates on a model, at most 20 per model. Each SHALL have:
- a label of 1–120 characters, unique within the model ignoring case;
- one fact table of the model;
- a grain of 1–20 model dimensions;
- 1–50 model measures;
- settings `enabled` and `autoRefresh`, both true by default.

Grain and measures SHALL hold no duplicates. A malformed body SHALL get 400 `bad_request`.

#### Scenario: Define an aggregate
- **WHEN** an admin defines "Sales by month and store" on the Sales fact with grain Month and Store and measures Net amount and Quantity
- **THEN** the aggregate is saved with no build yet, and a first build is requested

#### Scenario: Too many aggregates
- **WHEN** an admin defines a 21st aggregate on a model, including when two are defined at once with 19 existing
- **THEN** the API answers 409 `too_many_aggregates` and the model keeps at most 20

#### Scenario: Label taken
- **WHEN** an admin defines an aggregate whose label matches another of the model's ignoring case
- **THEN** the API answers 409 `aggregate_label_taken`

### Requirement: Aggregate validity
An aggregate SHALL be refused with 400 `invalid_aggregate`, naming each problem, against the model's current version when:
- its table isn't a fact table;
- a grain item isn't a physical dimension reachable through the joins;
- a measure isn't aggregated from that table;
- a semi-additive measure's date isn't in the grain;
- any table it reads, joined-through tables included, is from a Postgres source.

#### Scenario: Unreachable grain dimension
- **WHEN** the grain of a Sales aggregate includes a Web analytics dimension no join reaches
- **THEN** the save is refused with 400 `invalid_aggregate` naming that dimension

#### Scenario: Semi-additive without its date
- **WHEN** an Inventory aggregate keeps on-hand quantity, which is semi-additive over Snapshot date, and the grain lacks Snapshot date
- **THEN** the save is refused naming the measure and Snapshot date

#### Scenario: Postgres source
- **WHEN** the fact table, a grain dimension's table or a table joined through on the way comes from a Postgres source
- **THEN** the save is refused naming that table

### Requirement: Aggregate administration
Only admins SHALL list, read, define, change, refresh or delete a model's aggregates, through a signed-in session. Other users and API tokens SHALL get 403, and unknown models or aggregates 404.

Changing an aggregate's table, grain or measures SHALL make its earlier builds unusable and request a build. Changing only the label or `autoRefresh` SHALL keep its builds. Re-enabling an aggregate SHALL request a build when `autoRefresh` is on and it has no fresh build.

#### Scenario: Editor manages aggregates
- **WHEN** an editor with use of a model requests its aggregates
- **THEN** the API answers 403

#### Scenario: Grain changed
- **WHEN** an admin removes Store from an aggregate's grain
- **THEN** queries stop using its earlier build, and a new build is requested

#### Scenario: Label changed
- **WHEN** an admin renames a ready aggregate
- **THEN** it stays ready and queries keep using its build

### Requirement: Removing aggregates
Deleting an aggregate, or its model, SHALL remove its records at once. It SHALL remove its build files after the build grace period (see Superseded builds), so that queries and runs already reading them finish.

#### Scenario: Model deleted
- **WHEN** an unused model with two aggregates is deleted
- **THEN** their records are removed at once and their files after the grace period

### Requirement: Aggregate status
Each aggregate SHALL report one status, the first that applies:
1. `disabled` when it is not enabled;
2. `invalid` when it no longer fits the model's current version, with problems listed;
3. `ready` when it has a fresh build;
4. `building` when a build is waiting or running;
5. `failed` when its latest build failed;
6. otherwise `stale`.

#### Scenario: Model edited under an aggregate
- **WHEN** an admin saves a model version that deletes a measure an aggregate keeps
- **THEN** the aggregate is `invalid` naming the measure, is not used, and is not built until fixed

#### Scenario: Refreshing a ready aggregate
- **WHEN** a fresh aggregate is being rebuilt
- **THEN** its status is `ready`, it reports a build in progress, and queries keep using it

### Requirement: Aggregate details
Each aggregate SHALL report whether a build is waiting or running; its last successful build time, row count and file size; the fact table's row count at that build; its last error; its query hits; and its last use.

#### Scenario: Reduction shown
- **WHEN** an aggregate of 12 million sales rows builds into 40,000 rows
- **THEN** its status shows 40,000 rows against 12,000,000 fact rows

### Requirement: Builds
A build SHALL read the aggregate's table and joins as an unrestricted query of its grain and measures, write the result to a new file, and never change an existing build. Builds of one aggregate SHALL run one at a time.

A build whose aggregate was changed, disabled or deleted while it ran SHALL be discarded.

#### Scenario: Edited during a build
- **WHEN** an admin changes an aggregate's grain while its build runs
- **THEN** that build's result is discarded and a build of the new grain follows

### Requirement: Build failures
A build SHALL fail with a recorded error, leaving the previous build in place, when:
- its rows exceed `QUACKUI_AGGREGATE_MAX_ROWS` (default 5,000,000);
- it runs longer than `QUACKUI_AGGREGATE_TIMEOUT_S` (default 600);
- a source it reads changes while it runs;
- the model can't currently be queried.

#### Scenario: Too many rows
- **WHEN** an aggregate's grain yields more rows than the row cap
- **THEN** the build fails with an error saying so, and no partial file is used

#### Scenario: Source changes during a build
- **WHEN** a source file is rewritten while an aggregate built from it is running
- **THEN** that build fails as changed

### Requirement: Freshness
A build SHALL be fresh only while both of these hold:
- the aggregate's current definition, and the parts of the model's current version it reads (its table, the grain and measure definitions, and the joins reaching the grain), match those it was built from;
- every source it read has the same file identity, size and modification time, including its write-ahead log, schema fingerprint and, for CSV, read settings, as at build time.

Only a fresh build SHALL be used.

#### Scenario: Data appended
- **WHEN** rows are appended to the sales file after a build
- **THEN** the next query reads base rows and reflects the new rows

#### Scenario: CSV settings changed
- **WHEN** an admin changes a CSV source's read settings after a build
- **THEN** the build is no longer used

#### Scenario: Unrelated model edit
- **WHEN** an admin renames a dimension label, or adds a measure the aggregate doesn't keep
- **THEN** the existing build stays fresh

### Requirement: Refresh
An admin SHALL be able to request a refresh of an enabled, valid aggregate. With `autoRefresh` on, a build SHALL also be requested when the aggregate is found not fresh, both after each source scan and when a query or run skips it. SQL preview SHALL NOT request builds.

Requests SHALL coalesce, so at most one build per aggregate waits while another runs. Refreshing SHALL never block or fail a query. Disabled and invalid aggregates SHALL not be built.

#### Scenario: Refresh after new data
- **WHEN** the sales file changes and the next scan finds a Sales aggregate stale with auto refresh on
- **THEN** a build is requested, and once it is ready, queries use the aggregate again

#### Scenario: Auto refresh off
- **WHEN** a stale aggregate has auto refresh off
- **THEN** queries read base rows until an admin refreshes it

#### Scenario: Repeated requests
- **WHEN** ten queries skip the same stale aggregate within a second
- **THEN** one build runs

### Requirement: Automatic refresh limits
An automatic build request SHALL NOT be made when the latest build failed for the same definition and source state, or when a build of the aggregate ended within the last minute.

#### Scenario: Failure not retried in a loop
- **WHEN** a build fails over the row cap and the data and definition are unchanged
- **THEN** no further build is requested automatically, and an admin can still request one

### Requirement: Automatic use
A query SHALL read a fresh, enabled aggregate instead of base rows for each fact pass the aggregate can answer equivalently (see Pass eligibility). Among fitting aggregates the one with the fewest rows SHALL be used. Detail queries, dimensions-only queries, dimension aggregations and callers allowed no rows SHALL read base rows.

#### Scenario: Coarser query
- **WHEN** a query asks for Net amount by Month, and a fresh aggregate keeps Net amount by Month and Store
- **THEN** it is answered from that aggregate and equals the same query over base rows

#### Scenario: Dimension outside the grain
- **WHEN** a query asks for Net amount by Product, which isn't in the grain
- **THEN** it reads base rows

#### Scenario: Two facts, one covered
- **WHEN** a query asks for sales and returns by Month, and only sales has a fitting aggregate
- **THEN** the sales pass reads the aggregate and the returns pass reads base rows

#### Scenario: Smallest fitting aggregate
- **WHEN** aggregates by Month and Store (40,000 rows) and by Month (36 rows) both fit a query by Month
- **THEN** the Month aggregate is used

#### Scenario: Calculations over aggregates
- **WHEN** a query asks for a margin ratio calculation and percent of total Net amount by Month, and an aggregate keeps their measures by Month
- **THEN** both are computed from the aggregate's values and equal the base results

### Requirement: Pass eligibility
An aggregate SHALL fit a pass only when all of these hold:
- its table is the pass's root table;
- every dimension the pass groups, filters, partitions or folds by, every row-rule dimension it applies, and every dimension read by a dimension calculation in it is in the grain;
- no dimension calculation in the pass reads a row value of a measure;
- every measure is kept, and its requested aggregation can be derived from the kept parts.

#### Scenario: Filter outside the grain
- **WHEN** a query by Month filters on Channel, which isn't in the grain
- **THEN** it reads base rows

#### Scenario: Derivable override
- **WHEN** a query asks for Unit price~sum and Unit price~count, and the aggregate keeps Unit price as an average
- **THEN** both are answered from the aggregate, while Unit price~max reads base rows

#### Scenario: Calculation reading a measure's row value
- **WHEN** a query groups by a dimension calculation `if(row([Quantity]) > 10, "Bulk", "Single")`
- **THEN** it reads base rows

### Requirement: Equivalent rollups
From kept parts:
- `sum` SHALL be the sum of sums;
- `count` the sum of counts, and 0 when no rows match;
- `min` and `max` the min and max;
- `avg` the sum of sums over the sum of non-null counts, and empty when there are none.

Groups SHALL be exactly the groups of base rows, nulls included, and a group with no rows SHALL not appear.

#### Scenario: Average of averages avoided
- **WHEN** average unit price by Month is answered from a Month-and-Store aggregate
- **THEN** each value equals the average over that month's sales rows, not an average of store averages

#### Scenario: Unknown store
- **WHEN** sales rows have no store and the query groups by Store
- **THEN** the aggregate answers a null Store row with their total, as base rows do

#### Scenario: Count with nothing matching
- **WHEN** a row count with no dimensions is filtered to a month with no sales and answered from an aggregate
- **THEN** the result is one row holding 0

### Requirement: Rollup types and precision
Each value rolled up from an aggregate SHALL have the same type as over base rows. Integer, decimal, `count`, `min` and `max` results SHALL equal those over base rows. Floating-point sums and averages SHALL be equal up to floating-point rounding.

#### Scenario: Same types
- **WHEN** an integer Quantity sum and a row count are answered from an aggregate
- **THEN** their result column types and values are the ones the base query returns

### Requirement: Distinct counts
A `count_distinct` measure SHALL be answered from an aggregate only when its pass groups by every grain dimension directly, none of them masked for the caller. Each result group is then one aggregate group. Otherwise it SHALL read base rows, including inside a fold's "Other" rows.

#### Scenario: Exact grain
- **WHEN** distinct customers by Month and Store is queried and an aggregate's grain is Month and Store
- **THEN** it is answered from that aggregate

#### Scenario: Coarser grain
- **WHEN** distinct customers by Month is queried with the same aggregate
- **THEN** that measure reads base rows, so a customer buying in two stores counts once

#### Scenario: Masked grain dimension
- **WHEN** a caller with Store masked asks for distinct customers by Month and Store
- **THEN** that measure reads base rows

### Requirement: Semi-additive measures from aggregates
A semi-additive measure SHALL be answered from an aggregate whose grain holds its date dimension. Without that date in the query, the latest known date SHALL be chosen within each requested group among the aggregate's rows, after filters and row rules, and only that date's rows rolled up. Unknown dates SHALL be ignored, as over base rows.

#### Scenario: Stock by store
- **WHEN** on-hand quantity by Store is answered from an aggregate by Snapshot date, Store and Product
- **THEN** each store's value is the sum over products on that store's latest snapshot date

#### Scenario: Restricted latest date
- **WHEN** a UK-restricted user asks for on-hand quantity without the date, and Country is in the grain
- **THEN** the latest date is chosen among UK rows, as over base rows

### Requirement: Row security on aggregates
For a rule-limited caller, a pass SHALL be answered from an aggregate only when every dimension in their applicable rules is in its grain. The effective row filter SHALL then apply to the aggregate's rows before rollup. Otherwise the pass SHALL read base rows, with the usual reachability refusals. An aggregate SHALL never widen what a caller can see.

#### Scenario: Rule dimension in the grain
- **WHEN** a user restricted to Country "UK" queries Net amount by Month, and an aggregate's grain is Month and Country
- **THEN** it is answered from the aggregate with UK rows only

#### Scenario: Rule dimension outside the grain
- **WHEN** the same user queries with an aggregate whose grain is Month only
- **THEN** the pass reads base rows filtered to UK

#### Scenario: No rows allowed
- **WHEN** a user with no applicable rule queries a measure an aggregate fits
- **THEN** the result has no rows and lists no aggregates

### Requirement: Column security on aggregates
Hidden and masked fields SHALL behave the same whether a pass reads an aggregate or base rows, and the same column-security refusals SHALL apply.

#### Scenario: Masked measure
- **WHEN** a caller with Net amount masked queries it by Month and an aggregate fits
- **THEN** the column is empty, as over base rows

### Requirement: Consistent sources across a batch
Within a query batch or report run, aggregates SHALL be chosen against the same source state that the batch's stability checks use. A batch SHALL therefore never combine aggregate values and base rows from different versions of a source.

#### Scenario: Source changes before the batch starts
- **WHEN** a sales file changes after an aggregate was built and before a batch on its model starts
- **THEN** every query in the batch reads base rows for sales

### Requirement: Aggregates in results
A query result SHALL list the ids of the aggregates that answered any of its passes, or none. A result stored before this change SHALL read as listing none. SQL preview SHALL show the SQL that would run, including aggregate reads.

Each query that runs and reads an aggregate SHALL count a hit for it and update its last use. A result served from the result cache SHALL list the aggregates it was computed from, but SHALL NOT count hits.

#### Scenario: Served from an aggregate
- **WHEN** a query is answered partly from "Sales by month and store"
- **THEN** its result lists that aggregate's id and its SQL reads the aggregate instead of the sales table

### Requirement: Superseded builds
When a newer build becomes ready, earlier builds of that aggregate SHALL stop being chosen. Files of superseded builds, deleted aggregates and interrupted builds SHALL be deleted only after a grace period at least as long as the longest query, batch or report run timeout. If an aggregate file can't be read when a query runs, the query SHALL be answered from base rows.

#### Scenario: Old build cleaned up
- **WHEN** an aggregate is rebuilt during a long report run that pinned the old build
- **THEN** the run completes, and the old file is deleted after the grace period

### Requirement: Aggregate files in the query sandbox
Aggregate files a query uses SHALL be attached `READ_ONLY` from the aggregates directory after a containment check. Only those files SHALL be attached. They SHALL NOT become readable or writable in any other way.

#### Scenario: Aggregate files stay read-only
- **WHEN** a query reads an aggregate and SQL in the sandbox tries to write or copy into the aggregate's file
- **THEN** it is refused and the file is unchanged
