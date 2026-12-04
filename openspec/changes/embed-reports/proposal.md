# Proposal

## Why

Reports can only be viewed in the QuackUI workspace (issue #57). Teams that run their own portal or product want to show a QuackUI report inside it, to their own users, with each user seeing only their rows, without giving those users QuackUI accounts. Share links don't fit: they are long-lived addresses, have no user context, and the app forbids framing.

## What Changes

- Admins register **embedding apps** in File › Embedding: a name, the origins allowed to frame QuackUI for that app, and the groups its tokens may use. Creating an app (or rotating its key) shows a signing secret once; it is stored encrypted with `QUACKUI_SECRET_KEY`.
- The host application's server signs a **short-lived token** (HS256 JWT, at most 10 minutes) naming the app, the report, one of the app's groups, an external user id and optional user attribute values. The host puts it in an iframe at `/embed/<app id>#<token>`.
- The embedded viewer reads data as a principal in that group and Everyone, with the token's attribute values. Row security and column security apply exactly as for a member of the group with those attributes. The report must be viewable by that principal (folder access and model use).
- `/embed/<app id>` may be framed only by that app's origins; every other page keeps `frame-ancestors 'none'`.
- The embedded page is a **compact view**: the report's tabs and blocks fill the frame, with no QuackUI header, page frame or logo, and short error messages that a host can act on (expired token, not available).
- Creating, changing, rotating and deleting apps, and each embedded view (with the external user id), are in the audit log. Browser commands list, update and delete apps; none creates an app or returns a secret.

## Capabilities

### New Capabilities
- `report-embedding`: embedding apps, signed embed tokens, the embedded principal and its row and column access, framing by allowed origins, the compact embedded page and the File › Embedding admin page.

### Modified Capabilities
- `deployment`: framing stays denied everywhere except the embed page of an app, which its own origins may frame.
- `user-auth`: `POST /api/embed/view` and the frame-origin lookup need no session; the embed page ignores a required password change.
- `app-shell`: the embed page opens without sign-in, and admins have File › Embedding.
- `report-content`: an embedded view carries the images its report uses.
- `audit-log`: embedding events are recorded.
- `browser-commands`: commands to list, update and delete embedding apps.

## Impact

- New migration `0023_embed_apps.sql`; new `apps/api/src/embed/` (apps, token verification, routes); `Actor` gains token attribute values in `apps/api/src/access`; the share view's computation is reused for embedded views.
- `packages/shared` (schemas, audit actions); `apps/web/server.ts` and `headers.ts` (per-app `frame-ancestors`); `apps/web` embed page, File › Embedding, browser commands; README.
- Out of scope: interactivity inside the embed (prompts, drill, export), auto-resizing the frame, a JavaScript SDK, single-use tokens.
