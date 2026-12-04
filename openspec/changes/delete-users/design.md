# Design

## Context

Users are referenced from many tables. Almost every reference was written for deletion already: history columns (`created_by`, `updated_by`, `requested_by`, `run_as`, `owner_id`, `sender_id`, …) are `ON DELETE SET NULL`, and per-user state (sessions, API tokens, identities, group memberships, attribute values, reset links, OIDC flows, share links) is `ON DELETE CASCADE`. The one blocker is `folders.root_owner_id ... ON DELETE RESTRICT`: a user's My reports tree must be moved or deleted first (it may not exist yet: roots are created lazily by `privateRoot`).

Copies of a user's name or email outside `users`: `audit_log` (actor columns, `target_name`, details such as `details.user` with or without `details.userId`), `deliveries.sender_name` and `deliveries.target`, `run_logs` ("Cancelled by <name>"), `login_attempts.key` (`email:<addr>`) and `schedule_deliveries.recipients`.

Delivery authorisation looks recipient addresses up in `users`; an address with no account counts as an outside address, which can get data on unrestricted models. So a deleted user's address must leave recipient lists, not merely lose its account.

## Goals / Non-Goals

**Goals:** a single admin action that deletes an account atomically, with an explicit transfer-or-delete choice for content, last admin protection, no name or email left in QuackUI's own tables, and no data sent to the address afterwards.

**Non-Goals:**
- Soft deletion, undo or a recycle bin. The audit entry and backups are the record.
- Self-service account deletion.
- Pseudonymising IP addresses in the audit log (kept for security review; retention ages them out).
- Free-text mentions of a user inside report content, names or descriptions.

## Decisions

### D1. Hard delete, not a tombstone row
Delete the `users` row and let the existing foreign keys do their work. A tombstone would keep joins working but would have to be filtered out of every list, picker, group and count, and keeps an account that could be re-enabled. The schema was designed around `SET NULL`, and the audit log deliberately has no foreign keys.

### D2. API
- `GET /api/users/:id/deletion` → `{ reports, folders, schedules, apiTokens, shareLinks }`. `folders` counts subfolders (not the root); `schedules` counts every schedule the user owns, on any report.
- `DELETE /api/users/:id` with body `{ content: "transfer", transferTo: <uuid> }` or `{ content: "delete" }` (zod discriminated union in `packages/shared`). Returns 204.
Both are admin-only and name no token scope, so API tokens are refused like the other user-management endpoints. The body is required so the content choice is always explicit.

### D3. One transaction, fixed lock order
All work runs in a single service function (`apps/api/src/users/delete.ts`) in one transaction, taking locks in this order to match the rest of the code:
1. `pg_advisory_xact_lock(LOCKS.adminGuard)` then `pg_advisory_xact_lock(LOCKS.folders)` (folder create, move and delete take the latter).
2. The target user row `FOR UPDATE`; the caller's row (must still exist and be an active admin, else 409); the recipient row `FOR SHARE`.
3. Every report that is in the tree or has a schedule owned by the target, `ORDER BY id FOR UPDATE`, then the target's tree folders `FOR UPDATE` (reports before folders, as a report move locks its report and then the target folder; reports before schedules, as `lockReportOf` does), then those schedules `ORDER BY id FOR UPDATE`, then active runs. Reports created in the tree between the first read and the folder lock are locked after it.
Ids from the path and `transferTo` are lower-cased before comparing with the caller and the target.
Self-deletion is 409; the "another active admin" and "another active admin with a password" checks are extracted from `PATCH /api/users/:id` into a shared helper so the two paths can't drift. Recipient checks (exists, active, editor or admin, not the target) give 400.

Report create locks its folder `FOR KEY SHARE`, so a report can't be added to a locked tree folder mid-delete; folder ops are serialised by `LOCKS.folders`.

### D4. Transfer moves the tree as a unit
If the target has a non-empty tree: get the recipient's root with `privateRoot` (creating it if needed), check that 1 + the deepest folder of the target's tree stays within `FOLDER_MAX_DEPTH` counting the recipient root (else 400 `folder_too_deep`), create a subfolder "Transferred reports" (" (2)", " (3)", … on a sibling clash), re-parent the old root's direct child folders and direct reports into it, set `root_owner_id` to the recipient on every folder of the old tree, and delete the old root. The name carries no personal data; ids, revisions, schedules and runs are untouched. Entries: `folder.create` for the new subfolder, `folder.move` per moved child folder, `report.move` per moved direct report.

Alternative considered: naming the folder after the user. Rejected: it would keep the name the deletion is meant to remove.

### D5. Schedules follow the content choice
Transfer: `owner_id = recipient, config_rev = config_rev + 1, updated_at = now()` for every schedule the target owns. The alert state key already includes the owner, so alert state starts afresh; bumping `config_rev` keeps runs queued under the old owner from touching it. Cron registration is unchanged. One `schedule.update` entry per schedule with `changes.owner` from "Deleted user" to the recipient's email.
Delete: for schedules owned by the target on reports outside the tree, `cancelPending(... "schedule_removed")` then delete, with a `schedule.delete` entry each; then delete the tree's reports (cascading schedules, runs, revisions, images and share links) with a `report.delete` entry each, and the tree's folders deepest first (`parent_id` is `RESTRICT`). After commit: `schedules.unregister(ids)` (reconcile repairs a failure).

### D6. Runs
Inside the transaction, every queued or running run with `run_as` or `requested_by` = target (and not about to be cascaded away) is cancelled with the same conditional update `RunService.cancel` uses (`cancel_requested_at`, queued → `cancelled`, then `afterRun`), factored into a helper that works on a set of ids within a caller's transaction. Running runs stop at their next check in any process; after commit `runs.abortRuns(ids)` stops local ones at once. The log line says "Cancelled: user deleted". Existing "Cancelled by <name>" lines become "Cancelled by Deleted user".

### D7. Deliveries and personal data
Before deleting the row:
- `deliveries`: `sender_name = 'Deleted user'` where `sender_id` = target; `target = 'Deleted user'` where `target` equals the email (case-insensitive) and the delivery is finished; unsent ones to that address are cancelled with `cancelPending(... "recipient_removed")`.
- `schedule_deliveries.recipients`: remove the address (case-insensitive) and bump `revision`, which also invalidates unsent attempts. An email delivery left with no recipients is removed, rather than kept sending to no one and failing validation at its next save.
- `login_attempts`: delete rows keyed by the email, for sign-ins (`email:<addr>`) and reset requests (`reset-email:<addr>`).
- `run_logs`: log lines carry no user id, so replace exactly `Cancelled by <display name>` and `Cancelled by <display name> before it started` (the two lines `RunService.cancel` writes) with the "Deleted user" form, accepting that an identically named other user's lines are pseudonymised too.
- `audit_log`: actor columns → "Deleted user"/null where `actor_id` = target; `target_name` → "Deleted user" where `target_type = 'user'` and (`target_id` = target or `target_name` equals the email); in details of any entry linked to the user (actor, target or `details.userId`), replace string values equal to the email (case-insensitive) or the display name with "Deleted user", recursively; in any other entry, replace string values equal to the email. Whole values only: an address that merely contains theirs is someone else's. Entries whose `details.recipientId` is the user are linked too. Done in TypeScript over the selected rows, since the shapes vary.
- Then write `user.delete` (target name "Deleted user", details: content choice, recipient id and email, counts) and delete the row. The recipient, and the new owner in transferred schedules' `schedule.update` entries, are recorded by email, as schedule saves record owners, so deleting the recipient later scrubs them too.

### D8. Web
The Users preview gains **Delete user** (danger), disabled with a reason for your own account. It opens a dialog that loads the summary, shows the counts, offers "Transfer to" (a select of other active editors and admins, preselected to the current admin) or "Delete them", shows server errors inline, and has a destructive confirm button. On success the list is invalidated, so the user leaves it. Browser commands `users.deletion` (summary) and `users.delete` (`{ id, content, transferTo? }`, same confirmation via `askToDelete`).

## Risks / Trade-offs

- [A large tree makes a long transaction holding the folders lock] → deletion is rare and admin-driven; statements are set-based.
- [Email scrubbing may touch entries of someone else who typed that address] → it is the same address being erased.
- [The deletion entry doesn't say who was deleted by name] → by design; it keeps the id.
- [A transferred schedule may fail `owner_unavailable` if the recipient can't edit the report] → existing flagging applies; the summary shows how many schedules move.
- [Run log replacement by name can touch another user's identical name] → only the words "Cancelled by <name>" change; acceptable.

## Migration Plan

No schema migration. Rollback is a code revert; deleted accounts cannot be restored except from backup.
