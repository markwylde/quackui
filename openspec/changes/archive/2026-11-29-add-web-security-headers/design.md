# Design

## Context

`server.ts` is the only public server. It has several response paths (static file, index fallback, health, 404/405, proxy, 502). The API already sets `nosniff` on exports and images and `default-src 'none'; sandbox` on report images. `index.html` has an inline theme script that must run before first paint.

## Goals / Non-Goals

**Goals:**
- One place that adds headers, so no response path can be missed.
- A policy without `unsafe-inline` or `unsafe-eval` for scripts.

**Non-Goals:**
- HSTS (TLS ends at the operator's proxy), `Permissions-Policy`, CSP reporting, and an embedding opt-in.
- The Vite dev server, which needs inline scripts and websockets.

## Decisions

- **Wrap `fetch` in `createWebServer`.** The existing handler becomes `respond()`, and `fetch` applies `withSecurityHeaders()` to its result, setting each header only when absent. An `error` handler gives uncaught errors a plain 500 with the headers. Bun's own 413 for an oversized body never reaches our code and is left out. Setting headers at each `new Response` was rejected as easy to miss. The policy lives in `apps/web/headers.ts`, like `forwarded.ts`, and needs copying in the Dockerfile.
- **An upstream policy gets a second policy.** When the API sent its own CSP, `frame-ancestors 'none'` is appended as another policy. Browsers enforce both, so the sandbox on images is kept and cannot loosen the frame ban (`default-src` does not imply `frame-ancestors`).
- **`theme.js` in `public/` instead of a hash or nonce.** A hash would have to be computed from the built HTML; a nonce would need per-request HTML rewriting. A plain, non-module script from the same origin blocks painting just as the inline one did. It costs one small request per load (`no-cache`).
- **`style-src 'self' 'unsafe-inline'`.** ECharts tooltips set `innerHTML` with style attributes and dockview writes inline styles. Inline styles cannot run script.
- **`img-src 'self' data:`, `font-src 'self' data:`.** Vite may inline small assets as `data:` URLs. Only the PDF renderer draws images from `blob:` URLs, and it doesn't use this policy. Everything else falls back to `default-src 'self'`; `object-src`, `base-uri`, `frame-src` and `frame-ancestors` are `'none'`, `form-action` is `'self'`.
- **`z.config({ jitless: true })` first in the app.** zod 4 otherwise probes `new Function`, which CSP blocks (harmless, but logs a violation on every load). It can probe while schemas are constructed, so a module that only sets it is the first import of both entry points. `main.tsx` alone is not enough: the build moves zod and the schemas both entries share into a chunk that runs before `main`, and only a module both import is put there, first. The render-only page otherwise behaves as before.
- **`same-origin` referrer policy.** Report links go to other sites; report addresses should not.
- **No `X-Frame-Options`.** `frame-ancestors` covers every supported browser and two sources of truth would make the later opt-in harder.

## Risks / Trade-offs

- [A library uses something the policy blocks] → e2e tests listen from before navigation, exercise charts, tooltips and print, and fail on any `securitypolicyviolation`.
- [Operators framing QuackUI today break] → intended by the issue, stated in the README.
- [Wrapping rebuilds responses] → headers are set in place on the response we created, so streaming and `content-length` are untouched.
