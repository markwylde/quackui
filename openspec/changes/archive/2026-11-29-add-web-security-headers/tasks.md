# Tasks

## 1. Headers

- [x] 1.1 Add `apps/web/headers.ts` and apply it to every response in `server.ts`; verify with tests of the exact values in `apps/web/test/headers.test.ts` for page, client route, asset, `HEAD`, health, 404, 405, 500, 502, 503, API response, API redirect with cookies, and an API response with its own policy
- [x] 1.2 Copy `headers.ts` in `docker/web.Dockerfile`; verify the image starts, its page carries the headers and `/theme.js` is served as JavaScript
- [x] 1.3 Document the headers and the frame ban in `README.md`; verify the text matches the policy

## 2. App under the policy

- [x] 2.1 Move the theme script to `apps/web/public/theme.js`; verify with a test that `index.html` has no inline script and loads `/theme.js`
- [x] 2.2 Turn off zod's JIT in the first import of both entry points; verify with a test in a fresh process that building and parsing schemas makes no `Function` call
- [x] 2.3 Add an e2e test that a saved dark theme applies with the app bundle blocked, that a chart report with tooltips, Print and a download raise no policy violation, that injected inline and cross-origin scripts do not run, and that neither its own origin nor another can frame it; verify with `scripts/e2e.sh`

## 3. Integration

- [x] 3.1 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck`, `scripts/test.sh` and `scripts/e2e.sh`; verify all pass
