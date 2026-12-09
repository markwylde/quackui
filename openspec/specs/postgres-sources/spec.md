# postgres-sources Specification

## Purpose

Lets admins use PostgreSQL databases as live QuackUI sources: connections are stored with encrypted credentials, read only and time-bounded, introspected like file sources, and queried under the same limits and security as any other source.

## Requirements

### Requirement: Adding a Postgres source
Admins SHALL be able to add a Postgres source with a name, host, port (default 5432), database, username, non-empty password, TLS mode (`disable`, `prefer`, `require`, `verify-full`; default `prefer`) and optionally the schemas to include. Saving SHALL connect first and refuse details that fail; a saved source SHALL then be introspected without further action.

#### Scenario: Add a reachable database
- **WHEN** an admin adds a Postgres source with valid details
- **THEN** it appears in File › Sources as `pending`, then `ready` with the database's tables

#### Scenario: Unreachable database
- **WHEN** an admin saves a Postgres source whose host can't be found or reached, whose password is wrong, whose database doesn't exist or whose TLS handshake fails
- **THEN** the save is refused with that reason category and nothing is stored

#### Scenario: Unknown schema
- **WHEN** an admin saves a Postgres source listing a schema the database doesn't have
- **THEN** the save is refused naming the schema

#### Scenario: Scan can't be queued
- **WHEN** a Postgres source is saved and the scan request fails
- **THEN** the source is still created, and the response says the scan could not be queued

#### Scenario: Non-admin
- **WHEN** an editor or viewer calls the endpoint to add, edit, test or delete a Postgres source
- **THEN** the API answers 403 and nothing changes

### Requirement: Postgres connection details validation
A source name SHALL be 1–100 characters without `/` or line breaks, unique among Postgres sources ignoring case. A host SHALL be a single host name or IP address: not empty, no `/`, `,`, whitespace or control characters. Ports SHALL be 1–65535; database and username 1–63 characters. A connection to QuackUI's own metadata database SHALL be refused.

#### Scenario: Socket path refused
- **WHEN** an admin enters `/var/run/postgresql` as the host
- **THEN** the request is refused with 400 and no connection is attempted

#### Scenario: Several hosts refused
- **WHEN** an admin enters `db1,db2` as the host
- **THEN** the request is refused with 400

#### Scenario: Duplicate name
- **WHEN** an admin adds a Postgres source named `Warehouse` while one named `warehouse` exists
- **THEN** the save is refused naming the conflict

#### Scenario: QuackUI's own database
- **WHEN** an admin points a Postgres source at the host, port and database QuackUI stores its own data in
- **THEN** the save or test is refused

### Requirement: Testing a Postgres connection
Admins SHALL be able to test connection details without saving them, including a saved source's details with its stored password when no new password is entered and nothing that requires one changed. A test SHALL report success with the number of tables found, or a failure category.

#### Scenario: Test before saving
- **WHEN** an admin tests valid connection details
- **THEN** success is shown with the number of tables QuackUI would read, and no source is created

#### Scenario: Test a saved source unchanged
- **WHEN** an admin tests a saved source's details without entering a password or changing host, port, database, username or TLS mode
- **THEN** the stored password is used and the result is shown

#### Scenario: Test a saved source after editing the host
- **WHEN** an admin edits a saved source's host and tests without entering a password
- **THEN** the test is refused until the password is entered again, and no connection is attempted

### Requirement: Editing and deleting a Postgres source
Admins SHALL be able to edit a Postgres source's name, connection details and schemas; saving SHALL connect first, then make the source `pending` and introspect it again. Without a new password the stored one SHALL be kept, but changing the host, port, database or username, or weakening the TLS mode, SHALL require it. Deleting SHALL be refused while any model version uses the source.

#### Scenario: Keep the password
- **WHEN** an admin changes only the schemas of a saved source and saves without a password
- **THEN** the stored password is kept and the source is introspected again

#### Scenario: Redirected credentials
- **WHEN** an admin changes a saved source's host without entering the password
- **THEN** the save is refused

#### Scenario: TLS weakened
- **WHEN** an admin changes a saved source from `verify-full` to `prefer` without entering the password
- **THEN** the save is refused

#### Scenario: Edited during an introspection
- **WHEN** an admin saves new details while the source is being introspected with the old ones
- **THEN** the older introspection's result or error is discarded and the source is introspected with the new details

#### Scenario: Delete a source in use
- **WHEN** an admin deletes a Postgres source that any version of a model uses
- **THEN** the deletion is refused with 409 naming the model

#### Scenario: Delete an unused source
- **WHEN** an admin deletes a Postgres source no model uses
- **THEN** it and its stored credentials are removed

#### Scenario: CSV settings refused
- **WHEN** an admin saves CSV read settings for a Postgres source, even one named `budget.csv`
- **THEN** the request is refused with 409

### Requirement: Postgres credentials
A Postgres source's password SHALL be encrypted at rest with `QUACKUI_SECRET_KEY`, bound to its source, and SHALL never be returned by any API or screen or appear in logs, errors, audit entries or source status. Without a valid key, Postgres sources SHALL NOT be added, edited, tested or queried, and the rest of QuackUI SHALL keep working.

#### Scenario: Read back
- **WHEN** an admin opens a saved Postgres source
- **THEN** it shows that a password is set, not the password

#### Scenario: Missing key
- **WHEN** an admin adds or tests a Postgres source on an installation without `QUACKUI_SECRET_KEY`
- **THEN** the request is refused with 409 naming the setting

#### Scenario: Wrong key
- **WHEN** the configured key can't decrypt a stored password
- **THEN** the source shows status `error` naming the setting to admins, queries on it are refused without naming the setting, and file sources keep working

#### Scenario: Connection error with password
- **WHEN** a Postgres connection fails during a test, scan or query, with a password containing quotes or backslashes
- **THEN** the error shown, logged and stored contains neither the password, in any escaping, nor the connection string

### Requirement: Read-only bounded Postgres access
QuackUI SHALL access a Postgres source only for reading: the database SHALL be attached read-only, every session SHALL use read-only transactions, UTC as its time zone and a server-side statement timeout no longer than the operation's own timeout, and connections SHALL time out after 10 seconds. Introspecting or querying a Postgres source SHALL load no extension but Postgres support and reach no server but that source's.

#### Scenario: Write refused
- **WHEN** SQL in the query sandbox tries to create, change or delete anything in an attached Postgres database
- **THEN** it is refused and the database is unchanged

#### Scenario: Timeout reaches the server
- **WHEN** a query on a Postgres source runs longer than `QUACKUI_QUERY_TIMEOUT_S`
- **THEN** the API answers 504 `query_timeout` and the statement is cancelled on the Postgres server

#### Scenario: Cancel reaches the server
- **WHEN** a caller aborts a running query on a Postgres source
- **THEN** the statement is cancelled on the Postgres server

#### Scenario: No other database reachable
- **WHEN** SQL in the query sandbox tries to attach another database or connect elsewhere
- **THEN** it is refused

#### Scenario: Postgres support missing
- **WHEN** QuackUI runs without the Postgres extension installed and a Postgres source is scanned or queried
- **THEN** that source reports that Postgres support isn't installed, and file sources keep working

### Requirement: Postgres source catalog
A Postgres source's catalog SHALL list the tables, partitioned tables, views and materialized views the source's role can read in its chosen schemas (all non-system schemas when none are chosen), with columns, types, nullability, comments, and primary, unique and foreign keys within those schemas. Columns of types QuackUI can't model SHALL be marked unsupported.

#### Scenario: Keys from the database
- **WHEN** a Postgres source has a `sales` table with a foreign key to `products`
- **THEN** its catalog shows the foreign key and New model from this source joins the two tables

#### Scenario: Schema selection
- **WHEN** an admin limits a source to the `reporting` schema
- **THEN** only relations of `reporting` are in the catalog, under the schema name `reporting`, and foreign keys to other schemas are left out

#### Scenario: System schemas excluded
- **WHEN** no schemas are chosen
- **THEN** `pg_catalog`, `information_schema` and `pg_toast` relations are not in the catalog

#### Scenario: Table without privilege
- **WHEN** the source's role can't select from one table of a chosen schema
- **THEN** that table is left out and the rest of the catalog is read

#### Scenario: Views
- **WHEN** a chosen schema has a view and a materialized view
- **THEN** both are in the catalog with their columns

#### Scenario: Unsupported type
- **WHEN** a table has an array column
- **THEN** that column is marked unsupported and the table's other columns can be modelled

### Requirement: Postgres source statistics
Row counts SHALL be exact up to 1,000,000 rows; above that the database's own estimate SHALL be used. Column statistics SHALL come from at most 100,000 rows per relation and be marked sampled when the relation has more. A column SHALL be marked unique only from a declared primary or unique key, or when every row was read.

#### Scenario: Large table
- **WHEN** a Postgres table has 5,000,000 rows
- **THEN** introspection reads at most 100,000 of its rows for statistics, its statistics are marked sampled, and its row count is the database's estimate

#### Scenario: No false uniqueness
- **WHEN** a column of a 500,000-row table without keys has no duplicates among the rows read
- **THEN** it is not marked unique

#### Scenario: Small table
- **WHEN** a Postgres table has 1,000 rows
- **THEN** its row count is exact and its statistics are not marked sampled

### Requirement: Postgres structure checks
Every scan SHALL check the structure of each `ready` Postgres source against its schema fingerprint. A different structure SHALL make it `pending` until introspected. A check that fails SHALL leave it `ready` with its last catalog and log the reason. A `pending` or `error` Postgres source SHALL be introspected again by every scan. Data changes SHALL NOT need a scan.

#### Scenario: Column added in Postgres
- **WHEN** a column is added to a table of a ready Postgres source and a scan runs
- **THEN** the source is introspected again and gets a new schema fingerprint, and models using it need review

#### Scenario: Structure unchanged
- **WHEN** a scan finds a ready Postgres source's structure unchanged
- **THEN** it stays `ready` and its statistics are not collected again

#### Scenario: Rows added in Postgres
- **WHEN** rows are inserted into a table of a ready Postgres source
- **THEN** the next uncached query reflects them without a scan

#### Scenario: Database briefly down during a scan
- **WHEN** a ready Postgres source's server is down while a scan runs
- **THEN** the source stays `ready`, and queries on it answer 502 `source_unavailable` until the server is back

#### Scenario: Recovery from error
- **WHEN** a Postgres source is in `error` because its server was down when it was added or edited, and the server is back
- **THEN** the next scan introspects it and it becomes `ready`

### Requirement: Postgres query errors
A query that fails because a Postgres source can't be reached, its credentials can't be read, or the database refuses it SHALL be answered with 502 `source_unavailable` naming the source alias when it can be identified and a reason category, without the password, connection string or the server's raw message. In a query batch it SHALL fail the whole batch; in a report run, the affected blocks.

#### Scenario: Server down during a query
- **WHEN** a report runs on a ready Postgres source whose server is down
- **THEN** the API answers 502 `source_unavailable` naming the source, and reports on other sources keep working

#### Scenario: Server down during a batch
- **WHEN** a fresh query batch runs on a Postgres source whose server is down
- **THEN** the batch answers 502 `source_unavailable` without outcomes

#### Scenario: Server down during a report run
- **WHEN** a scheduled run's report reads a Postgres source whose server is down
- **THEN** the run records the blocks as failed with the source unavailable, without credentials

### Requirement: Postgres source browser commands
The browser command surface SHALL offer creating, editing, testing and deleting Postgres sources to admins, with the same rules as the screens.

#### Scenario: Admin adds a source by command
- **WHEN** an admin runs the command to create a Postgres source with valid details
- **THEN** the source is created as through the dialog
