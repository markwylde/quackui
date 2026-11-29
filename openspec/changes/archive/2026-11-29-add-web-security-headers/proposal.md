# Proposal

## Why

The web server sends no Content Security Policy, frame protection or `nosniff`, so any site can frame QuackUI and injected markup would run unrestricted (issue #42).

## What Changes

- The web service sends a Content Security Policy (including `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin` on every response it produces: pages, assets, errors and proxied API responses.
- A header the API already sets on a response is kept, so stricter per-response policies (report images are sandboxed) still apply; the frame ban is added beside it.
- The app stops relying on anything the policy forbids: the pre-paint theme script moves out of `index.html`, and zod's `new Function` probe is turned off.
- Nothing can opt out of the frame ban. A later embedding feature (#57) has to add its own explicit opt-in.

## Capabilities

### New Capabilities

### Modified Capabilities
- `deployment`: adds requirements for the security headers the public web service sends and for the app working under them.

## Impact

- `apps/web/server.ts`, a new `apps/web/headers.ts` (also copied by `docker/web.Dockerfile`), `apps/web/index.html`, `apps/web/public/theme.js`, `apps/web/src/lib/zod-csp.ts`, `apps/web/src/main.tsx`, `apps/web/src/render/main.tsx`.
- Sites that frame QuackUI today stop working.
- The Vite dev server and the PDF renderer's server are unchanged; the render-only page only gains the zod setting.
