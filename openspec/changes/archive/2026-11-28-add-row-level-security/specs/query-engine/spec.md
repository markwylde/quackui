# Spec Delta

## MODIFIED Requirements

### Requirement: Result cache
Results SHALL be cached in Postgres under a key hashing the engine version, model id and version, normalised spec, effective limit, the caller's effective row filter, and each source's id, fingerprint and current file size and modification time read at query time. A result SHALL not be stored if a file changed while it ran. Entries SHALL expire after a TTL (0 disables the cache) and be purged periodically, also when the cache exceeds its total size cap. Callers MAY bypass the cache.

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

### Requirement: SQL preview
`POST /api/models/:id/query/sql` SHALL check and compile a spec like a query, including the caller's effective row filter and its refusals, and return its SQL and parameters without running it or touching the cache.

#### Scenario: Preview
- **WHEN** an editor previews a two-fact query
- **THEN** they receive SQL with one aggregation pass per fact and no rows

#### Scenario: Restricted preview
- **WHEN** a UK-restricted user previews a query
- **THEN** the SQL and parameters show their row filter and no values from rules that do not apply to them
