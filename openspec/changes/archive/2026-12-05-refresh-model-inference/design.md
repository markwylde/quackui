# Design

## Context

`POST /api/models/draft` builds a new definition from ready catalogs. The model document detects drift using fingerprints saved with version bindings. Its editor validates the current definition and provides the **To check** queue, but has no action that runs inference against a changed catalog. The Sources page already polls through source scans, and new model drafts already have a workspace document type.

## Goals

- Use one inference engine for initial and refreshed drafts, with supporting evidence from introspection.
- Keep field identity and manual decisions stable across an additive change.
- Keep review in the model editor and publication behind the existing save action.

## Decisions

### Reuse the editor's review flow

Put **Re-infer changes** in the Home ribbon next to the save action in both new drafts and saved-model editors. The existing **Review changes** action opens Editing for a changed model. Use a short summary and the existing review list for proposed additions and references to fix. A confirmed schema addition can enter the proposed draft when it is compatible. Show optional suggestions outside the definition until selected. Once a suggestion enters the draft, its inference confidence determines whether it belongs in **To check**.

Associate each refresh request with the active edit session, the draft revision, and the base model version. Advance the draft revision for all edits, including browser commands and source binding changes. Before applying the response, check those values again and discard superseded responses. Leaving Editing or closing the document ends the request's authority to apply changes. Keep the latest draft and offer to retry when a newer edit supersedes the response.

### Merge on top of the current draft

Use one admin-only preview endpoint for refresh. Its shared request schema carries the edited definition, selected bindings and draft review state. A new draft omits the saved base. A saved draft supplies both model ID and expected version, which the server verifies before returning a proposal. A stale base enters the same version-conflict recovery as a save. Neither form writes a version. Keep initial draft generation available for callers starting from sources alone. Resolve bindings and validate readiness through the existing model route helpers. Run inference against the latest catalog snapshot. Where it is known, match an inferred candidate to its recorded origin before comparing its current semantic identity.

| Item | Semantic identity within a source binding |
| --- | --- |
| Table | Source ID, alias, schema and table |
| Dimension | Table and column |
| Measure | Table, column or row-count marker, and aggregation |
| Join | Both table and ordered column endpoints |
| Hierarchy | Ordered semantic keys of its levels |

Reserve all retained IDs and, for a saved model, IDs of fields published in any version before allocating IDs for new fields. Read historical IDs from immutable version definitions, including versions predating review metadata. Match retained fields through their source IDs before reusing an ID. On source replacement, remove or flag references owned by the old binding before resolving the new alias. Allocate fresh IDs even when both catalogs have identical physical names. Carry this rule through merge and save so a stale proposal cannot claim a published ID for a different source. For a measure edited from Sum to Average, use its recorded origin or its occupied generated ID to suppress the original proposal. For a manually approved distinct alternative, allocate a fresh ID if the inferred ID is taken. Resolve hierarchy levels and semi-additive targets to retained dimensions. Respect ignored tables, roles, measure-to-dimension conversions and removed joins. Show dependent or incompatible proposals as optional only when they can be presented with actionable validation. Keep broken references visible so an admin can repair or remove them. For a broken dimension or measure, expose a column picker on its bound table. An explicit choice keeps the field ID and compatible settings. Revalidate its type, aggregation and references before save. If inference already proposed the replacement column, reconcile the proposal with the repaired field using the normal semantic matching rules.

### Record suggestions and decisions from actual review

Record candidates shown in an applied inference response in the draft, with their semantic identity and adopted item ID where applicable. Persist explicit dismissals when an admin removes a suggestion or replaces it with a manual choice. Keep unselected optional suggestions available without treating them as dismissed. Carry decisions across subsequent requests and persist them with successful model saves. An ordinary save carries the existing record forward without adding current inference candidates. Keep dismissals when a column disappears and returns under the same source and semantic identity. Scope decisions by source ID as well as alias so replacing a source cannot inherit a different source's dismissals.

Save the structural identities and catalog fingerprint used for the last applied inference per binding. Use that snapshot to identify confirmed schema additions. Prefer a small inventory of table, column and constraint identities over a full copy of the catalog and its samples. For legacy versions, absent entries, and candidates arising from new rules or statistics on an existing schema, offer unmatched items as optional. A matching fingerprint cannot reconstruct what an admin was previously shown. A saved inference review may distinguish a new physical field even if the fingerprint recorded by a later manual save advanced.

### Verify review inputs and recover from conflicts

Return source fingerprint stamps for initial and refreshed inference. When starting a saved-model edit, use the fingerprints recorded in its base version. A newly attached or replaced source gets a stamp from its ready catalog. Persist stamps with the edit session and retain them on restore, refetch, and edits to other bindings. For an existing binding, advance its stamp only after the admin applies a fresh inference proposal or explicitly acknowledges the current catalog through the source conflict panel. That panel shows changed sources and validation problems and offers **Review updated schema** for a manual review. Keep unresolved problems in the draft. Invalidate the per-source query cache and verify that the validation catalog matches the stamp returned by the chosen review before applying it.

Check stamps for every interactive create and update, including browser commands that save through the editor. Compare them under the same source locks used at save time, before model validation. Continue to check the expected model version under its row lock. Existing manual API clients may omit the new review fields and use ordinary validation. Requests that submit inference review decisions must supply the complete reviewed binding set with its stamps. Keep the structural fingerprint check separate from validation against current statistics.

Use separate conflict codes for a changed source and a changed model version. A source conflict preserves the draft and offers fresh inference or manual schema review. For a model conflict, keep the original base and local draft through refetch and offer **Apply my edits to the latest version** or explicit discard. Compare the original base, local draft and latest version by item ID, binding, and model property. Carry one-sided changes forward and list overlapping edits for an explicit choice.

Implement the three-way merge as a pure operation on the base, local and published drafts. Return the merged draft and unresolved choices for the editor. Resolve bindings before matching items. If two independently added source IDs claim one alias, keep the published alias and let the admin discard the local binding or choose an unused valid alias. Rewrite only the local binding’s references and scoped review keys, carrying its fingerprint and inventory with its source ID. Then match independent additions by source-scoped semantic identity as well as ID. Keep the latest saved ID for equivalent additions and remap local references to it. For distinct additions sharing an ID, keep the latest saved ID, allocate a fresh local ID, and rewrite local hierarchy levels, semi-additive targets and adopted-suggestion references. If equivalent additions carry different settings, let the admin choose which settings to keep.

Union offered candidates across both sides and merge dismissals and restorations by three-way comparison. Surface conflicting decisions, including dismissal versus adoption or restoration. Carry origins with the selected items after remapping. Use the latest saved review inventory for shared bindings and the retained side’s inventory for exclusive bindings. Where stamps or reviewed inventories disagree for a shared binding, require explicit current-catalog review before saving. Manual acknowledgment advances the stamp and carries the last inference inventory forward. Applying fresh inference also updates the inventory. Set the latest model version as the base after reconciliation and validate the result before enabling Save.

Keep the edit session separate from the latest-version query. Store the original base, local draft, review decisions, inventories and binding stamps with both new and saved-model editor sessions in the workspace. Clear the session on successful save or explicit discard. Use the existing per-user storage scope and draft guard.

### Infer flat-table roles and folders from evidence

Preserve the declared-key rules and existing table-folder defaults. In the standalone-table branch, require a numeric measure candidate plus either a transaction/event table name or a transaction/event column pattern. Otherwise propose a dimension. Mark both standalone role outcomes unsure and explain the observed signals. Keep inference confidence explicit when the evidence is based on names or sampled values. Keep date parts, IDs, codes and lookup attributes as dimensions. Use recognizable column groups for proposed field folders, and fall back to the table folder for the rest.

Use the same scoped candidate discovery during introspection and inference. The introspector must collect dependencies independently for product, customer geography and store geography so one chain cannot take columns from another. Recognize prefixed calendar fields on the same table and qualify repeated levels by their ancestors.

Record a catalog evidence format version in the statistics written by introspection, separate from the structural fingerprint. Extend source reconciliation to schedule read-only introspection for outdated evidence even when file size and modification time match. Use the existing pending, ready and error lifecycle for affected sources, with a bounded scan worker and source-level retry. Once evidence is current, it is eligible for inference and the old schema fingerprint still matches when the file's structure is unchanged. While evidence is being collected, show source readiness and keep the current model draft available.

### Open an unsaved draft from Sources

Give each interactive upload an intent tied to the current Sources visit. Track the registered source by ID in the unfiltered source list. Reuse the existing polling and workspace draft document. Check the intent before requesting a draft and again before opening it. Consume it atomically before opening so repeated readiness updates open one draft. Leaving or reloading Sources cancels that intent. Starting another upload replaces it. A partial transfer interrupted before registration follows existing upload cleanup. After registration commits, the source survives cancellation of the draft intent, including loss of the registration response. The source list provides recovery by ID.

Treat registration and scan scheduling as separate outcomes. Once the upload is durably registered, return its ID with a separate scan-request warning if scheduling fails. The source preview retries the scan or starts inference for that source, depending on readiness. This also serves as the manual entry point after leaving Sources. Save model publishes version 1.

## Risks / Trade-offs

- Schema changes can invalidate a report field. Preserve its ID and surface the broken model reference so the admin can repair it before deciding to remove it.
- Existing versions lack recorded decisions. Show unmatched candidates as optional until the admin reviews them.
- A flat table can look transactional by name alone. Keep weaker guesses in the review queue and use existing join and aggregation validation.
- Sources queued for an evidence upgrade follow the existing availability rules during introspection. Preserve last-known catalog information for source browsing and expose failures through the existing scanner.

## Migration Plan

Add optional review metadata to model versions in a new migration. Treat earlier model versions as having unknown review history and unversioned catalog evidence as eligible for re-introspection. Restore older workspace drafts with missing binding stamps marked as requiring review. Keep their edits and require manual acknowledgment or applied inference for each unstamped binding before saving. Deploy the API and web together. The model definitions remain readable by the previous release, which can be redeployed with the additive migration in place. Any statistics rewritten by the earlier release become unversioned and eligible for re-introspection on upgrade.
