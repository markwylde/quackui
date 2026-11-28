# Design

## Context

ReportEditing owns draft history, validation, selection and the saved revision. File › New creates a persisted report before opening its editor. The palette already invokes active ribbon callbacks, but those callbacks use presentation labels and generally return no result. The HTTP client covers persisted resources while the shell and editors hold transient state.

## Goals / Non-Goals

Expose the outcomes of every interaction a person can perform in QuackUI. Gestures such as resizing a column get semantic inputs such as column ID and width. Browser chrome, host deployment and background maintenance belong to their existing tools.

## Decisions

- Install one tab-local facade at app startup. A typed registry backs help and invocation. Each entry owns its stable ID, validated input, result description, examples, side effects, availability predicate and handler. Use major API version 1 and additive changes within that version. A generic dispatcher lets callers enumerate and invoke even commands introduced after the caller was built.
- Return plain data as {ok:true,value} or {ok:false,error:{code,message,details}}. Map server error codes without losing validation details. List and inspect commands expose IDs, labels and role-appropriate values. Allow a browser File for upload and describe that input explicitly. Document which reads are paginated or bounded.
- Bind workspace commands to the shell and document commands to mounted editor actions by document identity. Extract shared actions for the UI and registry where handlers currently live inside components. Resolve bindings at invocation, recheck target and role, unregister on unmount or session change, and serialize conflicting draft edits. Resolve an edit after the committed state is inspectable. Calling DOM controls would couple the contract to labels, pointer positions and timing.
- Route persistence through existing API client operations and mutation success handlers so authorization, CSRF handling, query invalidation, revision conflicts and navigation match UI behavior. Keep run submission distinct from job completion. Return the run ID and expose status and results reads.
- Represent pending UI decisions as inspectable choices bound to their originating operation and target. Support responding from either the UI or the API and consume the decision once. Explicit save, discard and irreversible choices retain the UI's existing semantics.
- Maintain a reviewed, machine-readable coverage matrix in apps/web/browser-command-coverage.json mapping each file page, document action, editor property, menu, dialog and contextual interaction to command IDs and tests. Use it to detect missing coverage independently of registry self-tests. Multiple gestures for the same operation may map to one ID.

### Execution details

- Require the workspace docId for live editor mutations and recheck active identity at commit. Use resource IDs for persisted operations. Provide part references from inspection, including a block ID and field or part key where applicable. Explicitly document selection side effects when the selected object itself is removed.
- Share an editor transaction primitive between command and UI actions. Read the current snapshot, validate capacity and fields, allocate IDs and placement, apply the edit and record its undo boundary in one ordered transition. Resolve with the committed ID after publication. Keep command edits out of typing coalescence.
- Make pending a successful invocation value carrying an operation ID. Expose operations.inspect and decisions.answer, with terminal success, cancellation or error available by operation ID. Queue UI and command prompts together. Invalidate decisions on logout or target closure. For stale saves, include the recovery operation ID in error details. Preserve blocked-save reasons and underlying API errors through the shared save action.
- Key preview reads to the requested draft generation and effective query inputs, including prompts and drill context. After debounce, only return results associated with that request. Report supersession if the inputs change while waiting.
- Use public command IDs independent of ribbon IDs. Map equivalent ribbon, keyboard and context actions to the same handler in the coverage matrix. Define layout inputs in grid cells for grid layout, logical page pixels for free layout, and logical pixels for column widths. Document origin, snapping, clamping and the resulting geometry. Document tab-cap eviction in open-command help and return any evicted tab IDs.

## Risks / Trade-offs

- A background editor can retain a stale closure. Resolve the current document binding and verify its identity when executing.
- The command surface can drift as UI features evolve. Update the coverage matrix and associated tests with every user-facing change.
- Any script running in the page can call the facade. Treat the signed-in session as the authority, enforce permissions on the server and omit credentials from returned data and diagnostics.

## Migration Plan

Ship the facade with the web bundle once coverage and role tests pass. Existing clients keep their existing entry points. Rolling back the bundle removes the facade without a data migration.

## Live authoring improvements

Report and model transitions await a readiness signal from the active document. The signal identifies the workspace instance, tab and mode. It carries load errors and the wait ends if the target changes or the deadline expires. The existing pending decision envelope remains available for transitions that need a choice.

Detailed help includes JSON Schema for report authoring results and named links between resource IDs, document IDs, field IDs and block IDs. Layout help lists the supported units and page dimensions from the shared layout constants.

The grouped report edit command builds a candidate using the existing report reducer, validates the final definition, and commits through the editor's existing history. The Reading view exposes rendered table measurements separately from query results.
