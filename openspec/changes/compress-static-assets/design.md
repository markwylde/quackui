# Design

## Context

`apps/web/server.ts` (Bun.serve) is the only public entry point. `serveStatic()` returns `new Response(Bun.file(path))` for files under `STATIC_DIR`, and `index()` returns `index.html` for client-side routes. Neither looks at `Accept-Encoding`, and Bun.serve does not compress on its own. The build is `vite build` (run in `docker/web.Dockerfile`), whose output directory is copied whole into the image. See proposal.md for motivation.

## Goals / Non-Goals

**Goals:**
- Static files and the page go out Brotli- or gzip-encoded with no per-request CPU cost.
- Correct negotiation and cache keys (`Vary`).

**Non-Goals:**
- Compressing proxied `/api/*` responses (the proxy passes bodies through untouched, `decompress: false`).
- Conditional requests (`ETag`, `If-None-Match`), which the server does not do today.
- zstd.
- Compression in the Vite dev server.

## Decisions

### D1. Precompress at build time, not per request
The issue asks for precompressed assets. Hashed assets never change after the build, so Brotli at quality 11 and gzip at level 9 are paid once, and the server only chooses a file. Per-request compression (`Bun.gzipSync`, `CompressionStream`) would cost CPU on every uncached request, cannot afford quality 11, and needs a cache to be reasonable.

### D2. A small module, called from a Vite plugin
`apps/web/precompress.ts` exports `precompressDir(dir)`, which walks a directory and writes `<file>.br` and `<file>.gz` using `node:zlib` (`brotliCompressSync`, `gzipSync`). `vite.config.ts` registers an inline plugin (`apply: "build"`) that calls it from `closeBundle` on the resolved `build.outDir`. Every `vite build` therefore produces the copies, wherever it is run, and the function is unit-testable without Vite.
- Alternative: `vite-plugin-compression`. Rejected: a dependency for ~40 lines, and AGENTS.md prefers built-ins.
- Alternative: a separate script after `vite build` in `package.json`. Rejected: a build run as plain `vite build` would silently skip it.

Which files: by extension, `.js .mjs .css .html .svg .json .map .txt .xml .webmanifest`. Minimum size 1024 bytes. A copy is kept only when smaller than the original. Existing `.br`/`.gz` files are never themselves compressed. When a compressible file does not get a copy (too small, does not shrink), any `<file>.br` / `<file>.gz` already beside it is deleted; files of other types are not touched, nor is a `.br`/`.gz` beside them (it may be a real download from `public/`), and a file that does get one has it overwritten, so a run over a reused directory cannot leave a stale copy for the server to pick.

The built `index.html` is under 1 KB today, so the page goes out unencoded until it grows; that is one packet either way, and the spec's page scenario is conditional on copies existing. The same code path serves it, so the server test uses a fixture page large enough to have copies.

The PDF renderer image runs the same `vite build` and copies the same `dist`, so it also gets the copies. Its own static server ignores them (headless Chromium on localhost). The cost is a few seconds of build and a little image size; a switch to turn the plugin off there is not worth a second build mode.

### D3. The server picks a sibling file per request
A shared helper builds the response for a file path:
1. Parse `Accept-Encoding` into weights (`q`, default 1; `*` covers encodings not named). An encoding is acceptable when its weight is above 0.
2. Unless the request has a `Range` header, try `br` then `gzip`: when acceptable and `<path>.<ext>` exists, send that file with `Content-Encoding` and `Content-Type` set from the original path (`Bun.file(original).type`; `text/html; charset=utf-8` for the page).
3. Otherwise send the original, also when the request refuses `identity` (`identity;q=0`, `*;q=0`): RFC 9110 lets a server answer unencoded rather than 406, and a 406 for a script helps nobody.
4. Set `Vary: Accept-Encoding` when any encoded copy exists for the file, whichever is sent.

Server preference order (br, then gzip) decides between acceptable encodings; client weights only rule encodings in or out (`gzip;q=1, br;q=0.5` gets Brotli). `x-gzip` counts as `gzip` (RFC 9110 §8.4.1.3). Brotli at quality 11 is in practice the smaller copy for text, and honouring relative weights adds code for no real client. An explicit weight for an encoding wins over `*`.

A request with `Range` skips step 2 entirely and gets exactly today's response for the original file, since a range of an encoded copy is a different thing from a range of the file.

Existence is checked with `Bun.file().exists()` per request: at most two extra `stat` calls, on a path that already does one. A startup index of the directory was considered and rejected as state to keep correct for no measurable gain.

`.br` and `.gz` files stay directly requestable as ordinary files (`/assets/app.js.br`); they hold nothing the original does not.

`Content-Length` comes from the encoded file, as Bun sets it from the `Bun.file` body. HEAD keeps working the same way.

### D4. Tests
- `apps/web/test/precompress.test.ts`: `precompressDir` on a temp directory (large script, tiny file, PNG, incompressible text, idempotent second run).
- `apps/web/test/server.test.ts`: negotiation scenarios against `createWebServer` with a fixture directory holding real `.br`/`.gz` copies. `fetch` is called with `decompress: false` so headers and raw bodies can be asserted.
- `apps/web/test/server.test.ts` also covers HEAD, a file with only one copy, and refusals (`br;q=0`, `*;q=0`, `identity;q=0`). The existing proxy test already shows API bodies and headers passing through untouched.
- `scripts/smoke.sh`: finds the main script in the served page and asserts `Content-Encoding: br` for `Accept-Encoding: br` and `gzip` for `gzip`. CI does not build the web image or run the smoke script (it runs lint, typecheck, unit tests and the renderer image), so the production-image scenario is verified by running `docker compose up -d --build` and the smoke script by hand for this change, and by every later smoke run.

## Risks / Trade-offs

- [A cache that ignores `Vary` serves Brotli to a client that cannot decode it] → `Vary: Accept-Encoding` is on every response for a file with copies; every current browser accepts both encodings anyway.
- [Stale copy beside a newer original] → copies are written by the same build that writes the originals, into an output directory Vite empties first; and each run overwrites or deletes the copies of every file it visits (D2).
- [Build time] → Brotli 11 on a few MB of scripts adds a few seconds to the image build.
- [Image size] → grows by roughly a third of the text assets' size.
