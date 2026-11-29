# deployment Specification

## Purpose
Defines how QuackUI is packaged, configured and started so that a fresh clone runs end to end with a single Docker Compose command.

## Requirements

### Requirement: One-command startup
A fresh clone of the repository SHALL start a working QuackUI instance with `docker compose up -d` and no other host prerequisites than Docker with Compose v2.

#### Scenario: Fresh clone starts
- **GIVEN** a machine with Docker and Compose v2 and no other project tooling
- **WHEN** the user runs `git clone` followed by `docker compose up -d`
- **THEN** the web UI, the API and Postgres all start and report healthy without further manual steps

#### Scenario: Web UI reachable
- **WHEN** the stack is healthy
- **THEN** the web UI is reachable on host port 8080 by default and serves the login page

### Requirement: Single public entry point
The web service SHALL serve the UI and proxy `/api/*` to the API service, so browsers use one origin for both.

#### Scenario: API via web origin
- **WHEN** a browser requests `/api/health` on the web origin
- **THEN** the response comes from the API service

### Requirement: Health reporting
The API SHALL expose `GET /api/health` reporting overall status and the status of its Postgres connection, returning HTTP 200 only when it can serve requests.

#### Scenario: Healthy API
- **WHEN** Postgres is reachable and migrations are applied
- **THEN** `GET /api/health` returns 200 with `{"status":"ok"}` and a per-dependency status

#### Scenario: Database unavailable
- **WHEN** Postgres is unreachable
- **THEN** `GET /api/health` returns 503 and identifies the database as failing

### Requirement: Automatic database migrations
The API SHALL apply pending Postgres schema migrations on startup, exactly once even if several API instances start together, before reporting healthy.

#### Scenario: First boot
- **WHEN** the API starts against an empty database
- **THEN** all migrations are applied in order and recorded so they are not re-applied

#### Scenario: Concurrent starts
- **WHEN** two API instances start simultaneously against the same database
- **THEN** each migration is applied exactly once

### Requirement: Data and upload volumes
The API container SHALL mount a host data directory at `/data` and a persistent volume at `/uploads`, and Postgres data SHALL persist in a named volume across restarts.

#### Scenario: Data survives restart
- **WHEN** the user runs `docker compose down` then `docker compose up -d`
- **THEN** user accounts, other Postgres records and files in `/uploads` and `/data` are still present

#### Scenario: Host data directory
- **WHEN** the user places a file in the repository's `./data` directory on the host
- **THEN** the file is visible to the API container under `/data`

### Requirement: Writable storage on a fresh clone
On startup the API SHALL ensure `/data/samples` and `/uploads` exist and are writable by the user the application runs as, whether or not `./data` existed on the host and whatever host user owns it, without changing ownership of anything else under `/data`.

#### Scenario: Missing data directory
- **WHEN** the stack starts on a fresh clone where `./data` does not exist
- **THEN** samples are generated successfully

#### Scenario: Different host user
- **WHEN** `./data` is owned by a host user whose uid differs from the container's default
- **THEN** samples are generated successfully and files outside `/data/samples` keep their ownership

#### Scenario: Private data folder
- **WHEN** `./data` is owned by another host user with mode `0700` and `QUACKUI_UID` is not set
- **THEN** the API runs as that folder's owner and samples are generated successfully

#### Scenario: Run user without access
- **WHEN** `QUACKUI_UID` is set to a user that cannot traverse `/data`
- **THEN** the API container exits at startup with a message explaining how to fix it, and nothing under `/data` changes owner

#### Scenario: Symlinked samples directory
- **WHEN** `/data/samples` is a symbolic link
- **THEN** the API refuses to start and nothing at the link's target is created, changed or deleted

### Requirement: Environment configuration with working defaults
All runtime configuration SHALL be supplied through environment variables, each with a default that works for local use, and the compose file SHALL allow overriding them from a `.env` file.

#### Scenario: No .env file
- **WHEN** the stack starts without a `.env` file
- **THEN** it uses the documented defaults and starts successfully

#### Scenario: Override port
- **WHEN** `.env` sets `QUACKUI_PORT=9000`
- **THEN** the web UI is served on host port 9000

### Requirement: Startup ordering
Services SHALL wait for their dependencies to be healthy before starting: the API waits for Postgres, the web service waits for the API.

#### Scenario: Slow database
- **WHEN** Postgres takes longer than usual to accept connections
- **THEN** the API does not crash-loop and becomes healthy once Postgres is ready

### Requirement: Trusted reverse proxies
`QUACKUI_TRUSTED_PROXIES` SHALL list, comma separated, the IPs and CIDR ranges of reverse proxies in front of the web service; it is empty by default. When the connecting address is listed, the client IP SHALL be the right-most `X-Forwarded-For` address that is not itself listed; otherwise it SHALL be the connecting address. Other client-sent forwarding headers SHALL always be ignored.

#### Scenario: Not configured
- **WHEN** no proxy is listed and a request carries `X-Forwarded-For`
- **THEN** the client IP is the connecting address

#### Scenario: Behind a trusted proxy
- **WHEN** a listed proxy forwards requests from two clients
- **THEN** each request has its own client's IP and they do not share an IP limit

#### Scenario: Connection bypassing the proxy
- **WHEN** an address that is not listed sends `X-Forwarded-For`
- **THEN** the client IP is the connecting address

#### Scenario: Forged leading entry
- **WHEN** a client sends `X-Forwarded-For: 6.6.6.6` and a listed proxy appends the address it observed
- **THEN** the client IP is the address the proxy appended

#### Scenario: Several trusted proxies
- **WHEN** the chain ends with the addresses of listed proxies
- **THEN** those are skipped and the next address to the left is the client IP

#### Scenario: Only listed addresses
- **WHEN** every address in the chain is listed
- **THEN** the client IP is the left-most one

#### Scenario: Unusable entry
- **WHEN** an entry that is not an IP address is reached before a client address is found
- **THEN** the client IP is the nearest listed address to its right, or the connecting address when there is none

#### Scenario: No forwarding header
- **WHEN** a listed proxy sends no `X-Forwarded-For`, or an empty one
- **THEN** the client IP is the connecting address

#### Scenario: Address written with a port
- **WHEN** a listed proxy writes the client as `203.0.113.7:5678` or `[2001:db8::7]:5678`
- **THEN** the client IP is the address without the port

#### Scenario: IPv4-mapped addresses
- **WHEN** a listed IPv4 proxy connects and its address is reported as IPv4-mapped IPv6
- **THEN** it is trusted

### Requirement: Trusted proxy validation
The web service SHALL refuse to start, naming the entry, when a listed trusted proxy is not an IP address or CIDR range, or covers every address.

#### Scenario: Invalid entry
- **WHEN** the list contains `10.0.0.0/40`, a host name or `0.0.0.0/0`
- **THEN** the web service exits at startup with a message naming that entry

### Requirement: Security headers on the public entry point
The web service SHALL send `Content-Security-Policy`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin` on every response it produces or proxies, including assets and errors. Where the API set one of these headers itself, its value SHALL be kept. Requests the HTTP server rejects before handling them are not covered.

#### Scenario: Page and asset
- **WHEN** a browser requests a page, a client-side route or a built asset
- **THEN** the response carries all three headers

#### Scenario: Error
- **WHEN** the web service itself answers a request with 404, 405, 500, 502 or 503
- **THEN** the response carries all three headers

#### Scenario: API response without its own policy
- **WHEN** the API answers a proxied request without these headers
- **THEN** the response reaches the browser with all three
- **AND** its status, body, cookies and `Location` are unchanged

#### Scenario: API response with its own policy
- **WHEN** the API answers with its own `Content-Security-Policy`, as it does for report images
- **THEN** that policy still applies, and the missing headers are added

### Requirement: Framing denied by default
The Content Security Policy of the web service SHALL deny framing by every site, including its own origin, on every response that carries it, and no setting SHALL turn this off.

#### Scenario: Another site frames the app
- **WHEN** a page on any origin loads a QuackUI page in a frame
- **THEN** the browser refuses to show it because of `frame-ancestors 'none'`

#### Scenario: API response with its own policy
- **WHEN** the API answers with its own `Content-Security-Policy`
- **THEN** `frame-ancestors 'none'` is enforced as well

### Requirement: Restricted content sources
The Content Security Policy SHALL load scripts, fonts and data only from QuackUI's own origin, with no inline script and no `eval`, and SHALL forbid child frames, plugins, `<base>` and forms that submit elsewhere. Ordinary links and redirects to other sites SHALL still work. Images and fonts MAY also come from `data:` URLs, and styles MAY be inline.

#### Scenario: Injected script
- **WHEN** a page contains an inline script or a script from another origin
- **THEN** the browser does not run it

#### Scenario: App under the policy
- **WHEN** a user signs in, opens a report with charts, uses a dark theme and prints or exports
- **THEN** everything works and the browser reports no policy violation
