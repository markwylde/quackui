# Tasks

## 1. Command contract and discovery

- [x] 1.1 Map the shell, file pages, documents, contextual actions and dialogs to stable command IDs. Record it in apps/web/browser-command-coverage.json and review the coverage matrix against the UI and existing specs, including role-specific and empty states.
- [x] 1.2 Install the versioned registry, help and invocation facade at app startup. Test listing, detailed examples, input validation, unknown commands, structured errors and session-dependent availability.
- [x] 1.3 Document discovery and execution with page-context JavaScript. Run the examples against the registry in a browser test.

## 2. Session and workspace

- [x] 2.1 Connect authentication, account, user administration and sample status. Test sign-in, sign-out, password changes, role restrictions, last-admin protection and credential redaction.
- [x] 2.2 Connect file navigation, lists, search, tabs, modes, preferences, panes, contextual actions and state inspection to shell actions. Verify user-driven changes appear in command reads and command-driven changes appear on screen.
- [x] 2.3 Implement live document targeting and inspectable pending choices. Test cancel, save, discard, expired targets, rapid tab switches, clean-tab eviction reporting, overlapping confirmations, duplicate responses, and a queued deletion answered by either user or agent.

## 3. Sources and models

- [x] 3.1 Expose source discovery, upload, scan, inspection and eligible deletion. Test a browser File upload, catalog inspection and restricted access.
- [x] 3.2 Connect model creation, source aliases, inferred draft review, field/table/join/hierarchy editing and validation to live model state. Test alternating UI and command edits before first save.
- [x] 3.3 Expose model browsing, version inspection, save, update and deletion. Verify version IDs, visible cache refresh and existing conflict and permission behavior.

## 4. Reports and queries

- [x] 4.1 Connect report listing, creation, opening, duplication, deletion, mode and draft inspection. Verify document identity, metadata, field IDs, block IDs and dirty state.
- [x] 4.2 Share block and field actions for tables, charts and crosstabs, including conversions and aggregation. Test ordered table insertion as one undo step, invalid inputs, redo, same-tick competing inserts at the limit and unique committed IDs.
- [x] 4.3 Connect selection, outline, layout, part properties, sorting, formatting, resize and reorder. Verify report UI and command inspection agree after each class of operation, including selection changes during a targeted edit and geometry round trips in both layout modes.
- [x] 4.4 Connect filters, prompts, answers, drill, query previews, refresh and result inspection. Test role-appropriate reading, validation feedback and preview-generation matching across rapid filter changes, pending fetches and failures.
- [x] 4.5 Connect revision-aware save and discard. Test typed save errors, keep/reload recovery decisions, independent user/agent rename undo and edits made while save is pending against the existing report editor behavior.

## 5. Runs and schedules

- [x] 5.1 Expose start, history, status, results and cancellation. Verify an agent can follow a returned run ID to its terminal state and inspect its revision and prompt answers.
- [x] 5.2 Expose schedule listing, timing preview, creation, editing, enable/disable and deletion. Verify persisted values and next-fire previews against the UI and check role restrictions.

## 6. Integration acceptance

- [x] 6.1 Exercise a full source-to-model-to-report-to-scheduled-run workflow in Docker Playwright using page evaluation alongside user gestures. Verify shared undo, saved revision, run results and schedule visibility.
- [x] 6.2 Check every coverage-matrix entry against registered help and a behavioral test. Verify Docker typecheck, lint, unit/integration tests and browser tests pass using the repository scripts.

## 7. Live authoring improvements

- [x] 7.1 Await report and model document readiness across browser transitions. Test direct follow-up edits and failed loads.
- [x] 7.2 Publish self-contained authoring help and result schemas. Verify layout units, limits and ID references.
- [x] 7.3 Add atomic grouped report edits. Test one-step undo and preservation after failure.
- [x] 7.4 Add Reading view table measurements. Verify clipping and recovery by resizing in Docker Playwright.
