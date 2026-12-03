# Tasks

## 1. Build

- [x] 1.1 Add `apps/web/precompress.ts` with `precompressDir(dir)` (design D2); verify with `apps/web/test/precompress.test.ts` covering a large script (both copies exist, are smaller and decode to the original), a file under 1 KB, a PNG, text that does not shrink, an unchanged second run, and a second run after a file changed and after one shrank below 1 KB (copies replaced and removed)
- [x] 1.2 Call it from a build-only plugin in `apps/web/vite.config.ts`; verify by running `scripts/bun.sh run --cwd apps/web build` and listing `.br` and `.gz` files beside the main script in `apps/web/dist/assets`

## 2. Server

- [x] 2.1 Negotiate the encoding for static files and the page in `apps/web/server.ts` (design D3); verify with `apps/web/test/server.test.ts` tests for every scenario of the "Compressed static files" requirement, including HEAD, a file with only a gzip copy, and the refusal cases
- [x] 2.2 Say in the docs that describe the web service (README or `docs/`) that the UI's files are served precompressed; verify the text matches the behaviour

## 3. Integration

- [x] 3.1 Assert in `scripts/smoke.sh` that the main script of the running stack is answered with `Content-Encoding: br` for `Accept-Encoding: br` and `gzip` for `gzip`, with `Vary: Accept-Encoding`; verify by building the web image fresh (`docker compose build web`) and running the same requests against a container of it, since CI does not run the smoke script
- [x] 3.2 Check the PDF renderer still works with the copies in its `dist`: verify `scripts/renderer-test.sh` passes
- [x] 3.3 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh` and verify all pass

## Workflow follow-up

- Archive the change after the pull request is merged.
