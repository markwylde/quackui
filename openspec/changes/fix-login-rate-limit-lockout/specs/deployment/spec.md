# Spec Delta

## ADDED Requirements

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
