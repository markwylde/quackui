# Proposal

## Why

The web service sends every built asset uncompressed: the main script is 848 KB on the wire even when the browser sends `Accept-Encoding: gzip, br` (issue #41). First load is several times slower than it needs to be on a slow link.

## What Changes

- The web build writes a Brotli and a gzip copy next to each compressible file it produces (scripts, styles, HTML, SVG, JSON, source maps, web manifests and other text) of at least 1 KB, when the copy is smaller than the original.
- The web service answers a request for a static file, or for the page of a client-side route, with the best copy the request's `Accept-Encoding` allows (Brotli before gzip), with `Content-Encoding`, the original file's `Content-Type`, and `Vary: Accept-Encoding`.
- Requests that do not accept either encoding, and files with no compressed copy (images, fonts), are answered as today.
- Proxied `/api/*` responses are not touched.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `deployment`: adds a requirement that the public web service serves its static files compressed.

## Impact

- `apps/web/server.ts`: static file and index responses.
- `apps/web/precompress.ts` (new) and `apps/web/vite.config.ts`: the build step that writes the copies.
- `docker/web.Dockerfile`: no change; the image's `dist` grows by the size of the compressed copies.
- `docker/renderer.Dockerfile`: no change; it runs the same web build, so its `dist` gets the copies too (unused there).
- `scripts/smoke.sh`: checks the running stack's main script is served encoded.
- No new dependencies (`node:zlib`). No API or database change.
