# Tasks

## 1. Storage and principal

- [x] 1.1 Add migration `0023_embed_apps.sql` (`embed_apps`, `embed_app_groups`) and `packages/shared/src/embed.ts` (app, create/update requests, token claims, view request, error codes) with audit actions; verify with typecheck and shared schema tests for origins (canonical form, http only for loopback, `[::1]`, punycode, no path, wildcard, space or `;`) and Everyone refused as a group
- [x] 1.2 Add `Actor.attributes` and `embedViewer`, used by `rowAccessFor` instead of stored values; verify with access tests that rows follow the token's attribute values, missing values give no rows, the access key differs by attribute values and stays unsecured at policy revision 0, and existing access tests pass

## 2. API

- [x] 2.1 Add `embed/apps.ts`: create (sealed secret, 100 limit, unique name), list, update, rotate, delete; verify with tests for secret shown once and unrecoverable without the key, `secret_key_missing` with its embedding message, duplicate names, the 100 limit, group removal on group delete, audit entries
- [x] 2.2 Add `embed/token.ts` HS256 verification and claim checks; verify with unit tests for valid, wrong signature, wrong-length signature, non-canonical base64url, `none`/other alg, lifetime over 600 s, future `iat`, skew, expired, oversize, wrong `iss`, unknown attribute, wrong kind, over 1,000 values
- [x] 2.3 Add `POST /api/embed/view` and `GET /api/embed/apps/:id/frame`; verify with integration tests for one invalid body (unknown app, forged), expired, group not in app, folder not shared, row rule with attributes, hidden column, rotation, folder grant removal and report edit during a view, `Retry-After` on 503, the 300 per address limit, audit entry with `sub` and attribute names only, `no-store`, sessions ignored
- [x] 2.4 Add admin routes `/api/embed/apps`, `/api/embed/apps/:id`, `/api/embed/apps/:id/rotate`; verify with tests for admin only, API token refused, validation errors
- [x] 2.5 Serve `/embed/<uuid>` with per-app `frame-ancestors` and `no-store` in `apps/web/server.ts`/`headers.ts`, and add `embed/view` to the long-route timeout; verify with web server tests for allowed origins, unknown app, API failure, stored origins that would inject directives, the timeout, and that other pages keep `'none'`

## 3. Interface

- [x] 3.1 Add the `/embed/:appId` page (compact view, theme parameter, error states) outside the sign-in gate; the token removed from the address and no browser commands installed; verify with component tests for each state, the stripped fragment, and that its only API call is the view
- [x] 3.2 Add File › Embedding for admins (list, create with secret shown once, edit, rotate, delete) and audit labels; verify with component tests
- [x] 3.3 Add `embedding.list`, `embedding.update`, `embedding.delete` browser commands with coverage entries; verify with the command and coverage tests
- [x] 3.4 Document embedding (app setup, token claims, signing example, origins, attributes, bearer-token and rotation caveats) in `README.md`; verify the example signs a token the API accepts (unit test of the documented snippet's output)

## 4. Integration

- [x] 4.1 Add an e2e test: admin creates an app with the test host's origin, a host page served on a second origin (`http://127.0.0.1:<port>` from the test while QuackUI is on `localhost`) frames a signed token and the report shows, a page on another origin is refused framing and a bad token shows nothing (row limiting by token attributes is covered by the API tests); screenshots of File › Embedding and the embedded report in light and dark; verify with `scripts/e2e.sh`
- [x] 4.2 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck`, `scripts/test.sh` and `openspec validate --all`; verify all pass

## Workflow follow-up

- Archive the change after merge, as the project does.
