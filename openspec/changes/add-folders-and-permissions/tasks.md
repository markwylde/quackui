# Tasks

## 1. Schema and authorization core

- [ ] 1.1 Add the next free migration for D1 including the upgrade backfill; verify a Postgres test that upgrades seeded old data and finds Shared, grants, personal roots, schedule owners and run principals
- [ ] 1.2 Add shared contracts for groups, folders, grants and effective permissions; verify `scripts/bun.sh run typecheck`
- [ ] 1.3 Implement the access module (D2, D3, D6); verify tests for inheritance, combined groups, Everyone, private trees, role ceilings, admin bypass and 404 versus 403

## 2. Groups, folders and grants API

- [ ] 2.1 Add group and membership routes; verify tests for unique names, protected Everyone, admin only and delete cascade
- [ ] 2.2 Add folder, folder grant and model grant routes; verify tests for who may manage top-level and nested folders, the depth limit on create and move, non-empty delete, cycle refusal, hidden ancestors, sibling names and grant retention across model versions
- [ ] 2.3 Add the admin listing of all users' private folders, including disabled users'; verify an admin can open, move and delete their reports while others get 404

## 3. Enforcement

- [ ] 3.1 Apply access to report routes, add move and `folderId`, and scope name uniqueness; verify API tests for each reports scenario, including duplicate with an empty body choosing the default folder
- [ ] 3.2 Apply model use to model routes and to query, batch and preview through `QueryService`; verify revoked use returns 404 for a cached query
- [ ] 3.3 Restrict source routes; verify the data-sources scenarios
- [ ] 3.4 Apply access to run list, detail, results, cancel and schedule routes; verify paging stays full with hidden runs interleaved and that filtering by a hidden or unknown report id returns an empty list
- [ ] 3.5 Add schedule ownership and worker checks (D7); verify tests for a disabled owner, an owner reduced to view or demoted, `owner_unavailable` at fire and at execution, ownership change and schedule deletion while queued, and `access_denied` for manual runs
- [ ] 3.6 Add the all-routes access test; verify callers lacking the role get the same 403 for hidden and unknown ids, others get 404, and the test fails when a route has no entry
- [ ] 3.7 Update the README roles, reports and runs sections; verify they describe folders, grants, ownership and the upgrade

## 4. Web

- [ ] 4.1 Add the folder tree, the admin view of private folders, search, folder choice on New and Duplicate, Move and folder management; verify component tests including hidden ancestors
- [ ] 4.2 Add File › Groups and the folder and model Permissions dialogs; verify component tests for inherited grants and admin-only navigation
- [ ] 4.3 Gate actions on effective permissions, show schedule owners and ownership warnings, and handle lost access in open documents; verify component tests
- [ ] 4.4 Extend browser commands for folders, groups, grants and move; verify the command coverage test passes

## 5. Integration

- [ ] 5.1 Add an e2e flow (create group and folder, grant, publish a private report, revoke); verify `scripts/e2e.sh` passes
- [ ] 5.2 Run `scripts/test.sh`, typecheck, lint and `scripts/smoke.sh`; verify all pass
