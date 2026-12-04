# Proposal

## Why

Admins can disable accounts but never remove them (issue #61). A disabled account keeps its name, email, private reports and schedules forever, so leavers can't be erased and their work stays stranded in a My reports folder nobody uses.

## What Changes

- Admins can delete a user from File › Users. Before deleting, they see what the user owns: reports and folders in their My reports, schedules they own, API tokens and share links.
- The admin chooses what happens to the user's content: **transfer** it to another active editor or admin, or **delete** it.
  - Transfer moves the whole My reports tree into a new "Transferred reports" subfolder of the recipient's My reports, and makes the recipient owner of every schedule the user owned, on any report.
  - Delete removes the private reports (with their schedules, runs, revisions and share links) and every schedule the user owned on other reports.
- Deleting is refused for the admin's own account and when it would leave no active admin (or no active admin with a password while password sign-in is for admins only), including under concurrency.
- Personal data goes: the account row, sessions, API tokens, share links the user created, SSO identities, group memberships, attribute values and pending reset links. History stays coherent: runs, revisions, deliveries and audit entries remain, with "created by"/"saved by" links cleared, and the user's name and email in delivery history, run logs and the audit log replaced by "Deleted user" (ids kept so entries still group).
- The user's queued and running runs are cancelled; pending sends made by the user are not sent; the user's address is removed from schedule recipients so it can't start receiving data as an outside address.
- Each deletion is audited (`user.delete`) with what was transferred or deleted, and each moved, re-owned or deleted item gets its usual entry.
- A `users.delete` browser command does the same with the same confirmation.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `user-auth`: admins can delete users; what happens to their content, runs, deliveries and personal data; last admin protection covers deletion.
- `access-control`: a My reports root goes with its user; deletion transfers or deletes private reports; schedule ownership can come from a transfer.
- `report-delivery`: a schedule's owner can be the recipient of a deleted owner's schedules.
- `audit-log`: deleting a user and the content it moves or deletes is recorded; the deleted user's name and email are pseudonymised in existing entries (Entry content changes).
- `app-shell`: File › Users offers Delete user with a dialog showing what the user owns and the transfer/delete choice.
- `browser-commands`: a command to delete a user.

## Impact

- API: `GET /api/users/:id/deletion` (summary) and `DELETE /api/users/:id` in `apps/api/src/users/`; no migration needed (existing foreign keys already cascade or clear, except `folders.root_owner_id`, handled in code).
- Schedules: pg-boss entries of deleted schedules are unregistered; transferred schedules are re-keyed by owner (alert state starts afresh).
- `packages/shared` request/response schemas and the `user.delete` audit action.
- `apps/web` Users page, audit labels, browser command and coverage map.
