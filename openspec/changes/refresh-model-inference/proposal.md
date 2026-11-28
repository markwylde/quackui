# Proposal

## Why

QuackUI infers a new model on request, then leaves admins to reconcile later schema changes one field at a time. A wide DuckDB table also needs useful draft measures and folders even when all its reporting data lives in one table.

## What Changes

- Prepare an unsaved model draft when a registered upload is ready. Open it once while the upload workflow is active, and retry cataloging or drafting from the registered source.
- Add **Re-infer changes** to new drafts and saved models. Propose fields and relationships, preserve manual edits and report field IDs, and let admins repair broken fields in place. Give fields inferred from replacement sources fresh IDs. Remember which suggestions the admin saw or dismissed.
- Improve inference for flat reporting tables. Propose fact roles, measures, folders and drill-downs. Collect updated hierarchy evidence for existing sources as well as new uploads.
- Check the source fingerprints on first and subsequent saves. Recover edited drafts after schema changes, workspace upgrades and concurrent saves, including competing source aliases.

## Capabilities

### Modified Capabilities

- `semantic-models` adds schema-aware re-inference, review recovery and better initial drafts for flat tables.
- `data-sources` refreshes outdated catalog evidence and adds an unsaved model draft to the interactive upload workflow.

## Impact

The change affects catalog inference and introspection, the model API and save transaction, and the Sources and model editor workflows. Retained fields keep their IDs for existing reports. Fresh inference uses catalogs and bounded statistics gathered during source scans.
