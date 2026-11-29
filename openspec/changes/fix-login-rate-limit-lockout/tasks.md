# Tasks

## 1. Refused attempts

- [x] 1.1 Record a password sign-in attempt only when neither limit is reached; verify with integration tests for retrying while limited, right password after the window, no cross-count in either direction, the oldest failure expiring, and concurrent attempts (replacing the test that expects all 25 to be stored)
- [x] 1.2 Record an SSO start only when allowed; verify with an integration test covering starts and links: refused ones are not stored, and one is accepted once the originals age out

## 2. Trusted proxies

- [x] 2.1 Parse and validate the trusted proxy list and resolve the client IP from the chain; verify with unit tests for every scenario in the deployment delta, CIDR boundaries and canonical IPv6
- [x] 2.2 Use it in the web server and refuse to start on an invalid list; verify with server tests (trusted, untrusted and unset) and a startup test
- [x] 2.3 Pass `QUACKUI_TRUSTED_PROXIES` to the web service in `docker-compose.yml` and document it in `.env.example` and README; verify with `docker compose config`
- [x] 2.4 Accept an address in `QUACKUI_PORT` in `scripts/smoke.sh`; verify the URL it builds for `8080` and `127.0.0.1:8080`

## 3. Integration

- [x] 3.1 Run lint, typecheck and the full test suite in Docker and verify all pass
- [x] 3.2 Boot the production web image with the setting empty, valid and invalid, and verify distinct forwarded clients get distinct IPs
