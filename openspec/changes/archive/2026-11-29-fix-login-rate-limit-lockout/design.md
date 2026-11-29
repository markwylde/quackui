# Design

## Context

`beginAttempt` inserts a row per key before counting, under per-key advisory locks, and success deletes the rows. `startAllowed` (SSO) does the same for one key. The API trusts a single-value `X-Forwarded-For` because the web proxy overwrites it.

## Goals / Non-Goals

**Goals:** refused attempts that never prolong a limit, and a correct client IP behind an explicitly listed proxy.

**Non-Goals:**
- Trusting `X-Forwarded-Proto`/`Host` from a proxy; `QUACKUI_PUBLIC_URL` already covers that.
- Changing the per-email limit into a per-email-and-IP one. Somebody who keeps guessing can still take each slot as a checked failure expires and so keep an email limited; that is the existing brute-force limit, not the retry defect, and changing it needs its own decision.
- The Vite dev proxy, which is never deployed.

## Decisions

**Count, then insert only when allowed, in the same locked transaction.** The advisory locks already serialise attempts per key, so checking first is safe and concurrent attempts cannot slip under the limit. Inserting and marking the row as refused was rejected: it needs a migration and grows the table during an attack. The insert is still made before the password is checked, and success still deletes it.

**Lock in a separate statement from the count.** Under READ COMMITTED each statement gets a fresh snapshot, so the count after the locks sees rows committed by the previous holder.

**Resolve the client in the web service, and keep sending the API one value.** The API's trust model is unchanged. The web service is the only place that knows the connecting address.

**The code lives in `apps/web/forwarded.ts`**, which the web image already ships; a new module would also need a Dockerfile change.

**With an empty list the connecting address is used as reported**, unnormalised, so existing keys don't change.

**When every address in the chain is listed, the left-most is used**, as other proxy-aware servers do. Falling back to the connecting address would bring the shared limit back for clients inside a listed range. A client inside a listed range can forge its IP under either rule, so the list must name only proxies the operator controls.

**Explicit IP/CIDR list, walked right to left.** A hop count or "trust everything" switch is spoofable when the port can also be reached directly. Parsing uses `node:net` (`isIP`, `BlockList`), so no dependency is added. IPv4-mapped IPv6 is reduced to IPv4 and IPv6 is written canonically so one client has one key. A port after an address (`1.2.3.4:5678`, `[::1]:80`) is dropped because some proxies add it.

**Fail at startup on a bad list**, since silently ignoring an entry would bring the shared limit back.

## Risks / Trade-offs

- [A listed address that clients can also connect from lets them forge their IP; Docker's bridge gateway is one when the port is published publicly] → README says to bind the published port to loopback (`QUACKUI_PORT=127.0.0.1:8080`) in that setup, and to list only proxies the operator controls; `scripts/smoke.sh` accepts that form.
- [A proxy that passes `X-Forwarded-For` through without appending] → README says the proxy must append or overwrite it.
- [Refused attempts are no longer stored] → nothing reads them; the limit still blocks password checks.

## Migration Plan

Deploy normally. Rows already recorded for refused attempts stop counting after 15 minutes and are removed by the existing 24-hour cleanup. Rolling back needs no data change.
