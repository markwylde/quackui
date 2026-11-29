# Tasks

## 1. Attributes and values

- [x] 1.1 Add the migration and shared schemas (definitions, values, kinds, rule conditions), token scopes and audit actions; verify with schema unit tests of every kind, fractions, unsafe numbers, unstorable text and mixed rule forms
- [x] 1.2 Add the attribute and user value routes with locking, audit and in-use checks; verify with integration tests of permissions, token scopes (unscoped, read-only and non-admin tokens), validation, revoking mapped values, duplicates, mapping changes, deletion in use and the delete/rule-save race

## 2. Row rules

- [x] 2.1 Accept and store attribute conditions, with kind checks on rule save and model save and audit details; verify with integration tests, including an unknown attribute, both values and attribute, and a kind rebind
- [x] 2.2 Resolve attributes in `rowAccessFor` and report missing ones in the preview; verify with integration tests of union, missing values, partly resolved rules, open tables, deleted attribute rows, cache, access key, run access, queued runs, run export after revocation, other users' keys and neighbouring large integers in a real column
- [x] 2.3 Document attribute rules in `README.md`

## 3. Single sign-on

- [x] 3.1 Read mapped claims from the ID token and UserInfo and convert them; verify with unit tests of every kind, unusable claim and claim name, the ID token winning and unverified email
- [x] 3.2 Sync values in the sign-in transaction and reconcile them at startup; verify with integration tests through the fake provider of change, absence, unusable claims, refusal, link, superseded callbacks, mapping edits in flight, concurrent sign-ins, issuer and client change, SSO off and audit (reordered values record nothing)
- [x] 3.3 Document claim mapping and stale claims in `README.md`

## 4. Interface

- [x] 4.1 Add File › Attributes, the values section of File › Users, and browser commands; verify with component tests and the command coverage test
- [x] 4.2 Add attribute conditions and missing attributes to the Row security editor and preview, and audit labels; verify with component tests
- [x] 4.3 Add an e2e test of a manual and an SSO-mapped attribute limiting rows, with light and dark screenshots

## 5. Integration

- [x] 5.1 Run lint, typecheck, unit, integration and e2e suites through the Docker scripts and `openspec validate --all`, and confirm they pass
