# Spec Delta

## ADDED Requirements

### Requirement: Compressed static files
The web service SHALL answer a request without `Range` for a file of the built UI, or for the page of a client-side route, with a Brotli or gzip encoding of it when `Accept-Encoding` allows one and the build produced one, preferring Brotli. The response SHALL carry `Content-Encoding` and the original file's `Content-Type` and `Cache-Control`. Every response for a file that has an encoded copy SHALL carry `Vary: Accept-Encoding`.

#### Scenario: Browser that accepts Brotli and gzip
- **WHEN** a browser requests a built script with `Accept-Encoding: gzip, br`
- **THEN** the response has `Content-Encoding: br`, a JavaScript `Content-Type` and `Vary: Accept-Encoding`
- **AND** its decoded body equals the original file

#### Scenario: Client that accepts only gzip
- **WHEN** a client requests a built script with `Accept-Encoding: gzip`
- **THEN** the response has `Content-Encoding: gzip` and `Vary: Accept-Encoding`

#### Scenario: Client that accepts no encoding
- **WHEN** a client requests a built script without `Accept-Encoding`, or with `Accept-Encoding: identity`
- **THEN** the response is the original file without `Content-Encoding`
- **AND** it carries `Vary: Accept-Encoding`

#### Scenario: Encoding refused with a zero weight
- **WHEN** a client requests a built script with `Accept-Encoding: br;q=0, gzip`
- **THEN** the response has `Content-Encoding: gzip`

#### Scenario: Wildcard
- **WHEN** a client requests a built script with `Accept-Encoding: *`
- **THEN** the response has `Content-Encoding: br`

#### Scenario: Wildcard refused
- **WHEN** a client requests a built script with `Accept-Encoding: gzip, *;q=0`
- **THEN** the response has `Content-Encoding: gzip`

#### Scenario: Unequal weights
- **WHEN** a client requests a built script with `Accept-Encoding: gzip;q=1, br;q=0.5`
- **THEN** the response has `Content-Encoding: br`, because any weight above zero accepts an encoding and the service prefers Brotli

#### Scenario: Only a gzip copy exists
- **WHEN** a file has a gzip copy but no Brotli copy and the request has `Accept-Encoding: gzip, br`
- **THEN** the response has `Content-Encoding: gzip`

#### Scenario: Nothing acceptable
- **WHEN** a request refuses every encoding the service has, including `identity`
- **THEN** the response is the original file without `Content-Encoding`, with status 200

#### Scenario: HEAD
- **WHEN** a client sends `HEAD` for a built script with `Accept-Encoding: br`
- **THEN** the response has `Content-Encoding: br`, the `Content-Length` of the Brotli copy and no body

#### Scenario: Page of a client-side route
- **GIVEN** the build produced encoded copies of the page
- **WHEN** a browser requests `/login` or `/` with `Accept-Encoding: gzip, br`
- **THEN** the page is sent with `Content-Encoding: br`, `Content-Type: text/html; charset=utf-8` and `Cache-Control: no-cache`

#### Scenario: File with no encoded copy
- **WHEN** a browser requests an image or another file the build did not compress
- **THEN** the response is the original file without `Content-Encoding`

#### Scenario: Range request
- **WHEN** a request for a built file carries a `Range` header
- **THEN** the response is what it would be without this requirement: taken from the original file, without `Content-Encoding`

#### Scenario: Caching unchanged
- **WHEN** a file under `/assets/` is sent encoded
- **THEN** it carries the same immutable one-year `Cache-Control` as the unencoded file

#### Scenario: Security headers kept
- **WHEN** a file is sent encoded
- **THEN** the response still carries the security headers of the public entry point

### Requirement: Build produces compressed copies
The web UI build SHALL write a Brotli and a gzip copy beside each text file it produces (scripts, styles, HTML, SVG, JSON, source maps, web manifests, plain text) that is at least 1 KB, keeping a copy only when it is smaller than the original. Files that are already compressed (images, fonts) SHALL get no copy, and a copy left by an earlier build beside a text file that no longer qualifies SHALL be removed. The production web image SHALL contain the copies.

#### Scenario: Large script
- **WHEN** the build produces a script of several hundred kilobytes
- **THEN** a Brotli copy and a gzip copy exist beside it, each smaller than the script and each decoding to it

#### Scenario: Tiny file
- **WHEN** the build produces a text file smaller than 1 KB
- **THEN** no copy is written for it

#### Scenario: Leftover copy
- **WHEN** the build runs over a directory where a file with copies has since shrunk below 1 KB
- **THEN** its copies are removed

#### Scenario: Changed file
- **WHEN** the build runs over a directory where a file with copies has changed
- **THEN** its copies decode to the new content

#### Scenario: Image
- **WHEN** the build produces a PNG
- **THEN** no copy is written for it

#### Scenario: Compressed download beside another file
- **WHEN** the build output holds `sample.csv` and a `sample.csv.gz` shipped as a download
- **THEN** the build leaves `sample.csv.gz` as it is

#### Scenario: Production image
- **WHEN** the production web image is built and its main script requested with `Accept-Encoding: br`, then with `Accept-Encoding: gzip`
- **THEN** the responses have `Content-Encoding: br` and `Content-Encoding: gzip`
