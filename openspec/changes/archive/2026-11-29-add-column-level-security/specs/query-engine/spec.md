# query-engine Specification

## MODIFIED Requirements

### Requirement: Result cache
Results SHALL be cached in Postgres under a key hashing the engine version, model id and version, normalised spec, effective limit, the caller's effective row filter and column access, and each source's id, fingerprint and current file size and modification time read at query time. A result SHALL not be stored if a file changed while it ran. Entries SHALL expire after a TTL (0 disables the cache) and be purged periodically, also when the cache exceeds its total size cap. Callers MAY bypass the cache.

#### Scenario: Repeat query served from cache
- **WHEN** the same query runs twice in a row
- **THEN** the second response says it is cached and returns the same rows

#### Scenario: Data change invalidates
- **WHEN** a source file's data changes (same structure), even before a rescan
- **THEN** the next query runs again and reflects the new data

#### Scenario: Equivalent specs share an entry
- **WHEN** two specs differ only in the order of filters or of values in an `in` filter
- **THEN** they use the same cache entry

#### Scenario: Different row filters
- **WHEN** users with different effective row filters run the same query
- **THEN** neither receives the other's cached result

#### Scenario: Rule changed
- **WHEN** a user's rule changes and they repeat a cached query
- **THEN** the result reflects the new rule

#### Scenario: Different column access
- **WHEN** a user with full access and one with a column masked run the same query
- **THEN** neither receives the other's cached result

### Requirement: Result format
A result SHALL list columns (field id, label, role, kind, DuckDB type, and whether it is masked for the caller) and rows as arrays in column order. Integers SHALL be JSON numbers within ±2^53 and strings beyond; decimals numbers when they have at most 15 significant digits, else strings; non-finite floats strings; booleans booleans; dates `YYYY-MM-DD`; timestamps ISO 8601 (`Z` only for time-zone-aware types). It SHALL include SQL, parameters, row count, truncation, duration, model version and cache status.

#### Scenario: Typed columns
- **WHEN** a query asks for year and sales quantity
- **THEN** the columns name both fields with their roles and types, and each row is `[year, quantity]` with numbers

### Requirement: SQL preview
`POST /api/models/:id/query/sql` SHALL check and compile a spec like a query, including the caller's effective row filter and column access and their refusals, and return its SQL and parameters without running it or touching the cache.

#### Scenario: Preview
- **WHEN** an editor previews a two-fact query
- **THEN** they receive SQL with one aggregation pass per fact and no rows

#### Scenario: Restricted preview
- **WHEN** a UK-restricted user previews a query
- **THEN** the SQL and parameters show their row filter and no values from rules that do not apply to them
