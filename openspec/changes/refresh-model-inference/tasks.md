# Tasks

## 1. Flat-table inference and catalog evidence

- [x] 1.1 Extend catalog inference to propose fact roles, measures and folders for wide reporting tables. Add catalog tests for a flat sales table, an unsure lookup dimension with numeric codes and the existing retail and web drafts.
- [x] 1.2 Share scoped hierarchy discovery between introspection and inference. Test real DuckDB tables with independent customer and store geographies, repeated levels, an unrelated column that would match an unscoped chain, one unsupported store chain beside a supported customer chain, and both sampled and exact dependencies.
- [x] 1.3 Version catalog evidence and schedule re-introspection of unchanged sources with outdated evidence. Use API integration tests for unchanged size, mtime and fingerprint, ready and error transitions, and successful retry after a failed upgrade.

## 2. Re-inference and versioning

- [x] 2.1 Implement reconciliation with stable IDs, origin matching and explicit dependency remapping. Test edited aggregations with occupied generated IDs, measure-to-dimension conversion, manual hierarchy levels, ignored tables, removed joins, semi-additive dates, and broken references. Test allocation against IDs from current and older published versions, including a model without review metadata.
- [x] 2.2 Record offered and dismissed suggestions from applied drafts and preserve the last reviewed schema inventory on save. Test a legacy version on an unchanged schema, candidates introduced by inference rule changes, a manual save before inference, removal and repeated refresh, save and reload, and a dismissed column that disappears and returns.
- [x] 2.3 Define shared request and response schemas for admin-only refresh of unsaved and versioned drafts. Implement the endpoint and source stamp checks for first saves and version saves. Use Postgres integration tests for role restrictions, unavailable sources, binding changes, a schema race before a first save, and separate source and model conflicts on update.

## 3. Editor and conflict recovery

- [x] 3.1 Add **Re-infer changes** to the Home ribbon. Reuse **To check**, keep optional proposals outside the definition, and refresh the validation catalogs. Test late responses after manual edits, browser-command edits, binding changes or closing Editing.
- [x] 3.2 Persist binding stamps with the edit session and add explicit manual schema review. Test restoring a pre-upgrade draft without stamps, source drift followed by reload, model refetch or a binding change, and successful saves after applying fresh inference or acknowledging the updated schema.
- [x] 3.3 Implement the pure three-way merge, resolving binding conflicts before field identity. Test both kinds of addition collision, rewriting local hierarchy and semi-additive references, concurrent dismissal and restore decisions, stamp and inventory conflicts, and re-aliasing or discarding a local binding with the same alias as a different published source.
- [x] 3.4 Connect merge choices to the stale-version editor flow. Exercise both alias choices, validation, successful save and a further concurrent save during recovery.
- [x] 3.5 Add in-place replacement column selection for broken dimensions and measures. Test type compatibility, ID and setting preservation, dependency validation, and reconciliation with an existing suggestion for the replacement.

## 4. Upload

- [x] 4.1 Return the registered source when scan scheduling fails and show the separate failure with a retry action. Add an API test that retries scanning the same ID without creating a second upload.
- [x] 4.2 Open one inferred draft when the active upload becomes ready. Test failure and retry, repeated polls, filtering, a second upload, navigation during each asynchronous stage, returning to Sources, interruption before registration, and reload after commit with a lost registration response. Verify partial-file cleanup and recovery of the registered source through the list. Verify that the upload's draft uses the initial source stamps.
- [x] 4.3 Update the Sources and Models workflow in the README and check that it matches the editor, upload and retry behavior.

## 5. Integration

- [x] 5.1 Run the catalog, API and web tests in Docker, plus the upload and schema refresh browser flows. Compare an existing report's results before and after an additive refresh and verify that the retained field IDs and values match.
- [x] 5.2 In Docker browser tests, recover a first-save conflict with a renamed field and dismissal intact and publish version 1. Repair a renamed measure column in place and run its existing report. Replace a source under the same alias with identical column names and distinguishable values, and verify the old report flags the missing field.
- [x] 5.3 Run `scripts/bun.sh run typecheck` and `scripts/bun.sh run lint`.
