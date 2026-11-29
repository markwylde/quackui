# Proposal

## Why

Sign-in attempts refused with 429 are still recorded, so anyone who keeps retrying holds an account (or a shared IP) over its limit indefinitely, even for the right password. Behind a TLS reverse proxy every user also shares one client IP, because the web proxy only records the address that connected to it (issue #35).

## What Changes

- A refused password sign-in no longer counts towards the email or IP limit, so retries while limited no longer prolong it; only checked failures in the window count.
- A refused SSO start or link no longer counts towards its IP limit. It has the same defect and shares the same table.
- New optional setting `QUACKUI_TRUSTED_PROXIES` (IPs and CIDR ranges, empty by default) on the web service. When the connecting address is listed, the client IP comes from the `X-Forwarded-For` chain; otherwise client-sent forwarding headers are still ignored.
- The web service refuses to start on an invalid `QUACKUI_TRUSTED_PROXIES`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `user-auth`: refused attempts don't count; the client IP may come from a configured trusted proxy.
- `single-sign-on`: refused starts don't count.
- `deployment`: trusted reverse proxies can be configured.

## Impact

`apps/api/src/auth/ratelimit.ts`, `apps/api/src/auth/sso-routes.ts`, `apps/web/server.ts`, `docker-compose.yml`, `.env.example`, README. No migration, no API shape change, and no change for installs that leave the setting empty. The recorded session IP also becomes correct behind a trusted proxy.
