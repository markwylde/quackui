# Tasks

## 1. API

- [x] 1.1 Reply `out_of_memory` from the worker for DuckDB out-of-memory errors while running; verify with worker tests that run out of memory (aggregate and sort), that errors quoting the words stay `failed`, and that the byte cap stays `too_large`
- [x] 1.2 Map it to 422 `query_out_of_memory` naming the limit, and log DuckDB's text; verify with a service test of a one-row query that the message names the limit and omits DuckDB's text, the slot is freed and a later query still runs
- [x] 1.3 Add the code to the batch outcomes; verify with a batch test whose other query still returns its result
- [x] 1.4 Say in `.env.example` what happens at the memory limit

## 2. Web

- [x] 2.1 Show the message in the block without a retry; verify with a block error test

## 3. Integration

- [x] 3.1 Run `scripts/bun.sh run lint`, `scripts/bun.sh run typecheck` and `scripts/test.sh` and verify all pass
