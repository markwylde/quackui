# Spec Delta

## MODIFIED Requirements

### Requirement: Result cache
Results SHALL be cached in Postgres under a key hashing the engine version, model id and version, normalised spec, effective limit, the caller's effective row filter and column access, and each source's id, fingerprint and current file size and modification time, and those of its write-ahead log (WAL) or its absence, read at query time. A result SHALL not be stored if a file or its WAL changed while it ran. Entries SHALL expire after a TTL (0 disables the cache) and be purged periodically, also when the cache exceeds its total size cap. Callers MAY bypass the cache.

#### Scenario: Repeat query served from cache
- **WHEN** the same query runs twice in a row
- **THEN** the second response says it is cached and returns the same rows

#### Scenario: Data change invalidates
- **WHEN** a source file's data changes (same structure), even before a rescan
- **THEN** the next query runs again and reflects the new data

#### Scenario: Change only in the WAL invalidates
- **WHEN** a change to a source is committed to its WAL and the main file's size and modification time stay the same
- **THEN** the next query runs again and reflects the change

#### Scenario: WAL of a symlinked source
- **WHEN** a source is a symlink to a DuckDB file and a change is committed only to the WAL beside the target file
- **THEN** the next query runs again and reflects the change

#### Scenario: WAL removed between queries
- **WHEN** a result was cached while a source had a WAL, and a checkpoint then removes the WAL
- **THEN** the next query runs again

#### Scenario: Checkpoint while the state is read
- **WHEN** a checkpoint moves a committed change from the WAL into the main file while a query reads their state
- **THEN** a result cached before that change is not served

#### Scenario: Unreadable WAL
- **WHEN** a result was cached while a source had no WAL, and the source's WAL state now can't be read
- **THEN** that cached result is not served

#### Scenario: Source path containing a question mark
- **WHEN** a source's real path contains `?` and a change is committed only to its WAL
- **THEN** the next query runs again and reflects the change

#### Scenario: Unchanged WAL keeps the cache
- **WHEN** a source has a WAL and the same query runs twice without a change
- **THEN** the second response says it is cached

#### Scenario: WAL changes while the query runs
- **WHEN** a source's WAL appears, changes or is removed while a query runs
- **THEN** the result is returned but not stored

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
