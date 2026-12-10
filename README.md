<img src="docs/logo.svg" alt="" width="88" />

# QuackUI

Self-hosted reporting on DuckDB. Point it at DuckDB, Parquet or CSV files, build a model,
then drag fields onto a page to make tables, crosstabs and charts.

![The report builder](docs/report-builder.png)

QuackUI is early but usable: sources, semantic models, the report builder (tables, crosstabs and
charts with prompts, drill and relative dates), runs and schedules, folders and permissions, row
security, single sign-on, export to CSV, Excel and PDF, and scheduled delivery with alerts all
work today.

## Run it

You only need Docker.

```sh
git clone https://github.com/markwylde/quackui.git
cd quackui
docker compose up
```

Open <http://localhost:8080> and sign in as `admin@quackui.local` / `quackui-admin`. You choose
a new password before anything else. Sample retail and web analytics databases are generated on
first boot, so you can start building reports straight away.

Anyone who knows the default password can make that first change, so set `QUACKUI_ADMIN_PASSWORD`
before exposing a new install to others; a password you set there need not be changed. Initial and
reset passwords set in File › Users must also be changed at the next password sign-in, and until
then the API answers 403 `password_change_required`.

Put your own `.duckdb`, `.parquet`, `.csv` or `.tsv` files in `./data`, or upload them in
File › Sources. Each Parquet or CSV file is a source with one table. QuackUI detects a CSV file's
delimiter, header and column types; an admin can override them in the source's CSV settings. CSV is
parsed again for every query, so convert large files to Parquet for speed. Subfolders of `./data` show as folders in File › Sources,
and uploads sit in an `uploads/` folder. Settings are in [`.env.example`](.env.example).

### Postgres sources

An admin can add a PostgreSQL database as a live source (File › Sources › Add Postgres source):
host, port, database, username, password, TLS mode and, optionally, the schemas to read. Queries
read the database directly, so results are current; QuackUI attaches it read-only, every session is
read-only with a statement time limit, and row and column security, row limits and timeouts apply as
for files. Adding one needs `QUACKUI_SECRET_KEY`, which encrypts the password; it is never shown
again or written to the audit log. Errors name what went wrong (wrong password, host not found,
timed out) and never quote the server.

- Connect as a role that can only read what reports need: `CREATE ROLE quackui_reader LOGIN
  PASSWORD '…'; GRANT CONNECT ON DATABASE shop TO quackui_reader; GRANT USAGE ON SCHEMA public TO
  quackui_reader; GRANT SELECT ON ALL TABLES IN SCHEMA public TO quackui_reader;`. Tables the role
  can't read are left out.
- Prefer `verify-full` TLS for a database across a network, and a replica for heavy reporting.
- Changing the host, port, database or username, or weakening TLS, needs the password again.
- QuackUI re-reads the structure on every scan; a changed table asks for model review as with files.
  Cached results last `QUACKUI_QUERY_CACHE_TTL_MIN`; **Refresh** reads the database again.
- QuackUI's own database can't be added as a source.

The web service sends a Content Security Policy, `X-Content-Type-Options: nosniff` and
`Referrer-Policy: same-origin` with every response it serves or proxies. Scripts come only from
QuackUI itself, and no site, including your own, can show QuackUI in a frame.

The UI's scripts, styles and other text files are compressed when the image is built, and sent
Brotli- or gzip-encoded to browsers that accept it. API responses are passed through as they are.

### Behind a reverse proxy

Set `QUACKUI_PUBLIC_URL` to the address browsers use, and `QUACKUI_TRUSTED_PROXIES` to the proxy's
IP or CIDR range (comma separated for several) as the web container sees it. Otherwise every user
appears to come from the proxy and shares one sign-in limit.

- The proxy must append to or overwrite `X-Forwarded-For`, not pass on what the client sent.
- List only proxies you control: a client connecting from a listed address can choose its own IP.
- A proxy on the Docker host usually appears as the compose network's gateway (for example
  `172.18.0.1`), and so can other connections to the published port. Bind it to loopback with
  `QUACKUI_PORT=127.0.0.1:8080` so only the proxy can reach it.

## Who sees what

- **Roles** set the most a user can do: viewers read and run, editors also build and change
  reports, admins manage everything (including models, users and groups) and see every report.
- **Folders** hold reports. Admins grant groups **view** or **edit** on a folder, and its subfolders
  inherit the grant. Every user also has a private **My reports**; a report created without a
  folder goes there, and moving it to a shared folder publishes it.
- **Models** are usable only by admins until an admin grants groups **use**. Seeing a report needs
  view on its folder and use of its model; changing it needs the editor role and edit as well.
  Users see only the sources behind models they can use, and only the runs of reports they can see.
- **Everyone** is a built-in group that every user is in.
- **Schedules** run as their **owner**, whoever last saved them. If the owner is disabled or can no
  longer edit the report, the schedule's runs fail with `owner_unavailable` until someone who can
  edit it saves it again.
- **Deleting a user** (File › Users › Delete user, admins only, never your own account) shows what
  they own first, then either **transfers** their My reports into a "Transferred reports" folder of
  another editor's or admin's My reports and makes that person owner of their schedules, or
  **deletes** their private reports and the schedules they owned. Their sessions, API tokens, share
  links and queued runs end, and their address leaves schedule recipient lists. Runs, revisions,
  deliveries and the audit log stay, with their name and email replaced by "Deleted user". The
  last active admin, and while password sign-in is for admins only the last admin with a password,
  can't be deleted.

Upgrading keeps today's access: existing reports move to a **Shared** folder that Everyone can edit,
and Everyone can use existing models. Report names become unique per folder and model. Back up Postgres first;
the upgrade can't be undone. Re-save any schedule the Schedules tab flags.

### Row security

Admins can limit which rows of a model each group sees: open the model and choose **Row security**
on the ribbon. While it is on, every query, value list, preview, run and export of that model is
filtered on the server; admins are not restricted.

- **Rules are allow-lists.** A group's rule is either **unrestricted** or a list of conditions, each
  "this dimension is one of these values". A row must match every condition of a rule; a user sees
  the rows allowed by any of their groups' rules. Empty values never match. There are no
  exclusions or ranges.
- **User attributes.** Instead of fixed values a condition can be "this dimension is one of the
  user's values of an attribute", so one rule gives each person their own rows. Define attributes in
  **File › Attributes** (text, whole number, date, or true/false), and set each user's values in
  **File › Users** or from a [single sign-on claim](#single-sign-on). Someone without a value of
  every attribute in a rule gets no rows from that rule; their other rules still apply. Whole numbers
  go up to 9,007,199,254,740,991; use text for longer ids. An attribute a rule uses can't be deleted.
- **No rule means no rows.** Turning security on with no rules hides every row from non-admins.
- **Queries that can't be filtered are refused**, not answered with fewer rows: a block whose
  fact table has no join path to a rule's dimension fails with `row_security_unreachable`, and a
  rule whose dimension the model no longer has (or now reads from another column) fails with
  `row_security_invalid` until an admin fixes it. Saving a model that removes or rebinds a rule
  dimension asks for confirmation first.
- **Value lists** for dimensions show only values on rows you may see. A dimension table marked
  **open reference data** is listed in full when it can't be connected to your rule; measures are
  always filtered.
- **Run history** is shown only to people whose data access matches the run's (and to admins).
  Changing a model's row security, or a user's groups or attribute values, hides the data of earlier runs from them;
  **Run now** shows the report with their own data. Schedules run with their owner's access.
- **Changes apply on the next request.** A browser tab that already loaded value lists or previews
  may keep showing them for a few minutes after a user's access is narrowed; signing out clears
  them, and every new query is filtered with the current rules.
- **Source statistics** (row counts, column statistics) of tables a secured model reads are
  hidden from non-admins.
- **Overlaps.** Row security protects only queries through the secured model. When another model
  that groups can use reads the same table of the same source, QuackUI asks an admin to
  acknowledge the overlap before turning security on, granting use or saving the model. A copy of
  the same data in another file or source is **not** detected.
- **Not covered:** protection from admins or anyone with access
  to the source files, and inference from aggregates over the rows you may see.

Row security adds a database migration. Rolling QuackUI back to a version without it would show
every row to everyone who can use a secured model: before any rollback, remove model use from
restricted groups, and back up Postgres before upgrading. A version with row security but without
attributes refuses queries of users whose rules use attributes, so give them other rules first. Single
sign-on doesn't refresh values under that version: after upgrading again, change each mapped
attribute's claim and back, which clears its values until each person's next sign-in.

### Column security

Admins can hide or mask columns of a source per group: open a model and choose **Column security**
on the ribbon. A protection covers the column in **every** model over the source, and every field
that reads it. Admins always see everything.

- **Levels.** Grant a group **full** or **masked** access to a protected column. A user gets the
  highest level of their groups, Everyone included; with none, the column is **hidden**.
- **Hidden** fields don't exist for the user: they aren't in the model, and a query, filter, value
  list or formula naming one fails as for an unknown field. A report that uses one still opens; that
  block says it can't be computed. Editors can keep hidden fields a report already has, not add them.
  Joins and row rules on a hidden column keep working. Join key column names can still be seen.
- **Masked** fields stay, with every value shown as `•••`, counts and formulas over them included.
  They can't be used in filters.
- **Runs, schedules and exports** read columns as the user they run as, and say when some are masked.
  Run history is shown only to people with the same column access (and to admins). Changing a
  protection or its grants hides the data of earlier runs from everyone else. An alert on a masked
  measure is not evaluated.
- **Deliveries** of a model with a field on a protected column go only to eligible accounts, as with
  row security.
- **Renamed columns.** If a protected column disappears from its source, models over it can't be
  saved until an admin protects the new column and removes the old protection.
- **Statistics** of protected columns are hidden from users without full access.
- **Not covered:** views and copies of a column (protect those too), a joined column that holds the
  same values (the editor warns), protection from admins or anyone with access to the source files,
  and inference from other columns, row counts or join results.

Column security adds a database migration. Rolling QuackUI back to a version without it would show
every column to everyone who can use a model over it: before any rollback, remove model use from
restricted groups, and back up Postgres before upgrading.

## Aggregates

Large fact tables can be summarised ahead of time. Open a model and choose **Aggregates** on the
ribbon (admins only). Each aggregate keeps one fact table's measures at a **grain** of dimensions the
table's joins reach, for example net amount and quantity by month, store and category. Queries read
an aggregate automatically when it gives exactly the result the base rows would. Otherwise they
read the base rows as before.

- **When it's used.** A query reads an aggregate when everything it groups, filters, folds or
  partitions by is in the grain (or fewer), and every measure is kept. Sums, counts, minimums,
  maximums and averages roll up exactly, so an average is never an average of averages. A distinct
  count is used only at the aggregate's exact grain. Semi-additive measures need their date
  dimension in the grain. When several fit, the smallest is used. Results list the aggregates they
  read, and SQL preview shows the read.
- **Security.** Row rules apply to an aggregate only when their dimensions are in its grain;
  otherwise the query reads base rows. Masked and hidden columns behave as with base rows.
- **Freshness.** An aggregate is used only while its definition, the model parts it reads and every
  source file it read (data, write-ahead log, schema and CSV settings) match its build. After a
  source scan, or when a query skips it, a stale aggregate with **auto refresh** on is rebuilt in the
  background. A failed build isn't retried until the data or definition changes, but an admin can
  always **Refresh** it.
- **Builds.** Each build writes a new DuckDB file under `/aggregates` (the `aggregates` volume). A
  build fails if it has more than `QUACKUI_AGGREGATE_MAX_ROWS` rows (default 5,000,000) or takes longer than
  `QUACKUI_AGGREGATE_TIMEOUT_S` seconds (default 600). The dialog shows each aggregate's status, its
  rows against the fact's rows, its size, when it was built, and how often queries used it. Old files
  are removed once no query, batch or run can still be reading them.
- **Not covered:** Postgres sources, calculated dimensions in the grain, and detail (row-level)
  queries.

`QUACKUI_AGGREGATES_DIR` moves the build files (default `/aggregates`).

## Conditional formatting

Select a table column or a crosstab value and open **Conditional formatting** in Properties.

- **Highlight rules** compare a cell's own value with a condition and style it with a tone
  (positive, negative, warning, information, neutral or accent) as a fill or text colour. The first
  matching rule wins. Every rule has an icon or bold, so nothing relies on colour alone, and its note
  (or condition) is read out by assistive technology. Numbers compare exactly and unrounded.
- **Colour scales** shade numbers from low to high, or either side of a midpoint. Automatic ends come
  from every row the block returned. Totals never take part in a scale, and take rules only if the
  author includes them.

Colours follow the light and dark themes and can't be customised. Runs keep the formatting they ran
with. Excel files show highlights as cell styles, with a comment on each cell a rule matched; PDF and
Print show them as on screen, in light colours; CSV holds values only.

## Tabs, sections, text and images

- **Tabs** split a report into pages of up to 20 blocks (10 tabs, 60 blocks in all). Reading and runs
  show one tab at a time and keep it in the address; a tab's data is queried when it is first shown.
  Refresh Data, runs and exports cover every tab.
- **Sections** repeat a tab once per value of a dimension, each with only that value's data, sort, top
  N and totals. Set them under **Section by** in Properties with nothing selected. At most 100 sections
  show on screen and in a PDF; CSV and Excel files hold all of them, with the section as the first
  column.
- **Text** blocks take Markdown: headings, bold, italic, code, lists and links. HTML shows as text.
- **Image** blocks show a PNG, JPEG or WebP uploaded to the report: at most 2 MiB and 4096 pixels per
  side each, 50 images and 20 MiB per report. Images are stored in Postgres as uploaded, including any
  EXIF metadata, and served only to people who can view the report. Ones neither the report nor a kept
  run uses are deleted after a day.

Agents use the browser commands `tabs.*`, `blocks.moveToTab`, `texts.*` and `images.*`; block commands
given no `tabId` act on the active tab, and `reports.results` takes a `section` value.

Older QuackUI clients can't save a report that uses any of this; the server refuses the save instead
of dropping it.

## Calculated fields

A calculation is a field defined by a formula over other fields, such as
`[Net amount] / [Quantity] * 100` or `if([List price] >= 100, "Premium", "Standard")`.
Admins add model calculations in the model editor (everyone who can use the model sees them);
report editors add their own from the Fields pane of a report. A measure calculation combines
aggregated values after grouping; a dimension calculation works row by row and can be grouped
and filtered. Formulas are checked as you type, division by zero gives an empty value, and
nothing a formula says reaches DuckDB as SQL. See `packages/formula/README.md` for the language.

Older QuackUI clients can't save a model or report that has calculations; the server refuses
the save instead of dropping them.

## Ask your data

Editors can type a question such as "revenue by region last quarter" in **File › New › Ask your
data** and get a draft report: one table, chart, crosstab or KPI, with the fields, filters and
calculations it chose listed in words beside a preview. **Create report** saves it as an
ordinary report to edit like any other; nothing about the question is kept.

It is off until an AI provider is configured:

```sh
QUACKUI_AI_PROVIDER=anthropic        # or openai: any OpenAI-compatible server
QUACKUI_AI_API_KEY=...               # or QUACKUI_AI_API_KEY_FILE=/run/secrets/ai_api_key
# QUACKUI_AI_MODEL=claude-opus-5-5   # the default for anthropic; required for openai
# QUACKUI_AI_BASE_URL=http://ollama:11434/v1   # a self-hosted or gateway endpoint
# QUACKUI_AI_TIMEOUT_S=60            # per attempt; a question takes up to three
```

What the provider sees: the question, today's date, the model's name and description, its
tables' labels and descriptions, and the id, label, type, table, folder and (for measures)
aggregation of each field the asker may see. It never sees data values,
SQL, row rules, other models, who is asking, or fields hidden or masked from the asker. Every
answer is checked like a saved report and compiled as the asker before it is shown, and the
preview runs with the asker's row and column security. Each editor may ask 20 questions in 10
minutes; questions are recorded in the audit log without their text.

## Single sign-on

QuackUI can sign people in through one OpenID Connect provider (Entra ID, Okta, Google, Keycloak,
Authentik and so on), alongside passwords.

1. Register QuackUI with the provider as a confidential web client using the authorization code
   flow. Set the redirect URI to `<QUACKUI_PUBLIC_URL>/api/auth/oidc/callback`, for example
   `https://bi.example.com/api/auth/oidc/callback`.
2. Set `QUACKUI_PUBLIC_URL`, `QUACKUI_OIDC_ISSUER`, `QUACKUI_OIDC_CLIENT_ID` and
   `QUACKUI_OIDC_CLIENT_SECRET` (see [`.env.example`](.env.example) for the optional settings) and
   restart. The API container needs outbound HTTPS access to the provider. QuackUI won't start
   with only some of these set, and refuses a provider whose endpoints aren't HTTPS.
3. The login page now shows a **Sign in with SSO** button (`QUACKUI_OIDC_LABEL` changes it).

How accounts are matched:

- **First sign-in** creates a **viewer** with no password, named from the provider. Admins change
  roles in File › Users; claims never change roles. `QUACKUI_OIDC_ALLOWED_DOMAINS` limits who may
  sign in by email domain (exact match, so `example.com` does not allow `sub.example.com`).
- **Existing non-admin accounts** are linked the first time someone signs in with the same
  **verified** email, keeping their role and reports. After that the provider's subject identifies
  them, even if their email changes. QuackUI records the last email the provider verified but never
  changes the account's own email.
- **Admins are never linked by email.** An admin signs in with their password, opens File ›
  Account and chooses **Link single sign-on**, re-enters their password and signs in at the
  provider. Any non-admin can link the same way.
- **Trust requirement:** QuackUI trusts the provider's `email_verified` claim. Only use a provider
  that doesn't let people claim addresses they don't own. Providers that don't send
  `email_verified` (in the ID token or UserInfo) can only sign in already linked accounts; configure
  the claim rather than expecting QuackUI to trust unverified email.
- Disabled accounts can't sign in. Users created by SSO have no password; an admin can set one with
  **Set password** in File › Users.

**Groups.** Set `QUACKUI_OIDC_GROUPS_CLAIM` (default `groups`) and `QUACKUI_OIDC_GROUP_MAP`, a JSON
object from claim values to existing QuackUI group names, e.g.
`{"finance-team":"Finance","sales":["Sales","Reporting"]}`. At each SSO sign-in a user's membership
of every mapped group is made to match the claim; unmapped groups are left alone. A missing claim
removes mapped memberships (and logs a warning), so a provider misconfiguration removes access
rather than keeping stale access. File › Groups marks mapped groups and the memberships SSO manages;
changes made there to a mapped group are overwritten at each member's next sign-in. When a mapping
is removed or a mapped group renamed, the memberships SSO gave are removed at the next restart.
Group names that match no group are ignored and logged.

**Attributes.** An admin can map an attribute to a claim in **File › Attributes** (the exact name of a
top-level claim). Each SSO sign-in sets the user's values from that claim, a single value or a list,
in the ID token or else UserInfo; without it, or when any part can't be used, they have none and see no
rows through rules that use it. Values set this way can't be edited in File › Users, only removed until
the next SSO sign-in. Changing the claim removes everyone's values at once. Map only claims people
can't change about themselves at the provider.

**Sessions.** SSO sessions end after `QUACKUI_OIDC_SESSION_MAX_HOURS` (default 24) even when active,
so someone removed at the provider can't keep using an SSO session past that time. Group and
attribute claims are only re-read at an SSO sign-in: an account that also has a password keeps its
last SSO-set groups and values when it signs in with the password, so use `QUACKUI_PASSWORD_LOGIN=admins` if that matters, and
disable an account in File › Users to end its access at once. Schedules a removed person owns keep
running until their account is disabled. Signing out of QuackUI does not sign out of the provider.

**Admins-only passwords.** `QUACKUI_PASSWORD_LOGIN=admins` lets only admins sign in with a password
(everyone else must use SSO, and existing non-admin password sessions end). Keep at least one admin
with a password as a way in when the provider is down; QuackUI logs a warning at startup if none has
one.

**Changing provider.** A new `QUACKUI_OIDC_ISSUER` is a new provider: sessions and links from the
old one stop working, and attribute values it gave are removed at startup (a new client id removes
them too). Non-admins are relinked by verified email on their next sign-in; admins sign
in with their password and link again from Account. An admin without a password needs another
admin to set one first.

**Turning SSO off.** Unset the `QUACKUI_OIDC_*` variables and `QUACKUI_PASSWORD_LOGIN`, then
restart. SSO sessions end, attribute values from claims are removed, and mapped group memberships
stay as they were (admins can remove them).
Users created by SSO have no password until an admin sets one in File › Users.

## API tokens

Scripts call the API with a token from **File › Account › API tokens**. It is shown once, always
expires (after a year at most), and can be revoked there at any time.

```sh
curl -H "Authorization: Bearer $QUACKUI_TOKEN" https://bi.example.com/api/reports
```

- A token acts as its owner, with the role, groups, row security and column security they have at each request.
- It can be limited to scopes. A `write` scope includes the `read` scope of its area.

| Scope                           | Covers                                                                      |
| ------------------------------- | --------------------------------------------------------------------------- |
| `reports:read`, `reports:write` | Reports, folders and images                                                 |
| `data:read`                     | Querying models and exporting reports                                       |
| `runs:read`, `runs:write`       | Runs and their exports, schedules and deliveries                            |
| `models:read`, `models:write`   | Models and sources                                                          |
| `admin:read`, `admin:write`     | Groups, attributes, permissions, data security, destinations, listing users |

- No token can manage tokens, passwords, single sign-on links or user accounts. `GET /api/auth/me`
  works with any token.
- Disabling a user or resetting their password, also by emailed link, revokes their tokens. Admins see and revoke a user's
  tokens in **File › Users**. Changing your own password keeps yours.
- Runs, reports and schedules made with a token stay after it is revoked. After a leak, check the
  owner's schedules too.
- Single sign-on doesn't end tokens: someone removed at the provider keeps theirs until they expire,
  are revoked or the account is disabled. Their groups and attribute values stay as at the last SSO
  sign-in.
- Only a hash is stored. An `Authorization` header without a QuackUI token (as some reverse proxies
  add) is ignored.

## MCP server

AI clients that speak the [Model Context Protocol](https://modelcontextprotocol.io) connect to
`https://bi.example.com/api/mcp` (Streamable HTTP, no sessions) with an API token:

```sh
claude mcp add --transport http quackui https://bi.example.com/api/mcp \
  --header "Authorization: Bearer $QUACKUI_TOKEN"
```

Clients that only launch local servers can go through `mcp-remote`:

```json
{
  "mcpServers": {
    "quackui": {
      "command": "npx",
      "args": ["mcp-remote", "https://bi.example.com/api/mcp", "--header", "Authorization:${AUTH}"],
      "env": { "AUTH": "Bearer quackui_pat_…" }
    }
  }
}
```

| Tool                            | Does                                             | Scope          |
| ------------------------------- | ------------------------------------------------ | -------------- |
| `list_models`, `describe_model` | Models you can query, and the fields you can use | `models:read`  |
| `query_model`                   | Query a model (at most 500 rows come back)       | `data:read`    |
| `list_reports`, `get_report`    | Reports you can view, with search                | `reports:read` |
| `run_report`                    | Start a run, with prompt answers                 | `runs:write`   |
| `get_run`, `get_run_results`    | A run's status and results                       | `runs:read`    |

- Each tool answers exactly as its REST endpoint does for the same token: the owner's role, grants,
  row security and column security apply, and a token only sees the tools its scopes allow.
- The endpoint takes tokens only; a browser session can't use it.

## Share links

A report can be shown, read-only and for a limited time, to people without an account. This is off
until an admin turns it on in **File › Share links**, which also lists every link.

People who can edit a report then use **Share** in Reading. A link has a name, an expiry (1 to 365
days), a group and optionally a password, and keeps the prompt answers applied when it was made.

- **What viewers see.** The saved report with current data, as a non-admin in the chosen group and
  Everyone, with no user attributes. Row and column security apply on that basis, whoever opens it.
  Editors choose Everyone or a group they are in; admins any group. The group or Everyone needs use
  of the model, but not of the folder.
- **Anyone with the address can open it.** The address is shown once; only a hash of it is stored.
  Set a password, sent separately, for data that shouldn't travel with the address.
- **When it stops.** When it expires or is revoked, when links are turned off, and while its creator
  couldn't create it (disabled, no edit on the report, not in the group), the group lost the model,
  or the report's prompts no longer accept its answers. All look the same to viewers.
- **What isn't sent.** SQL, filters, formulas, unused fields and error details. A block that fails
  or uses a field hidden from the group only says it can't be shown.
- **Limits.** Per link and 15 minutes: 60 views and 10 wrong passwords from one address, and 100
  wrong passwords in all. Behind a proxy, set `QUACKUI_TRUSTED_PROXIES` so addresses are told apart.
- **Audit log.** Creating, revoking, the setting, every view and every wrong password are recorded.

## Embedding

Reports can be shown inside another application, to that application's own users, without QuackUI
accounts. An admin registers the application in **File › Embedding** with:

- **Allowed origins**, such as `https://portal.example.com`: the only sites that may frame its
  reports. `http` is accepted only for `localhost` and loopback addresses.
- **Groups** (not Everyone) its tokens may use. A viewer reads data as a member of one of them and
  Everyone: reports in folders those can view, rows by row security, columns by column security.

Creating the app, or **Rotate secret**, shows a signing secret once (it needs `QUACKUI_SECRET_KEY`,
and is stored encrypted with it). Keep it on the host's server. For each page view, the host's
server signs a short-lived HS256 JWT and frames `https://<quackui>/embed/<app id>#<token>`:

```js
import { createHmac } from "node:crypto";

const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");

export function embedToken(secret, claims) {
  const input = `${b64({ alg: "HS256", typ: "JWT" })}.${b64(claims)}`;
  return `${input}.${createHmac("sha256", secret).update(input).digest("base64url")}`;
}

// const now = Math.floor(Date.now() / 1000);
// embedToken(secret, { iss: appId, report: reportId, group: groupId, sub: user.id,
//   iat: now, exp: now + 300, attributes: { Region: [user.region] } });
```

Any JWT library works too (HS256, the secret string as the key).

- **Claims.** `iss` the app id, `report` the report id (from its address), `group` one of the
  app's groups, `sub` your user's id (up to 200 characters, kept in the audit log), `iat` and `exp`
  at most 600 seconds apart. `attributes` sets user attributes by name, for row rules that use them;
  the viewer has no others. Unknown attribute names and values of the wrong kind make the token
  invalid, so renaming an attribute needs the host to send the new name.
- **The token is the credential.** Whoever holds it can view until it expires, from anywhere;
  allowed origins only decide who may frame the page. Issue a new one per page view. The page reads
  it from the fragment, which browsers don't send, and removes it from the address.
- **The page.** The report's tabs and blocks with current data and prompt defaults, scaled to the
  frame, with no QuackUI header. Add `?theme=dark` or `?theme=light` before the `#` to fix the
  theme. Viewers can't edit, change prompts, drill or export.
- **Stopping it.** Deleting the app stops all its embeds at once. Rotating the secret stops tokens
  signed with the old one immediately, so embeds fail until the host uses the new one.
- **Limits.** 300 views per app and address in 15 minutes, and a small number computed at once,
  apart from share links and exports. Every view is in the audit log with the app, report, group,
  `sub`, attribute names (not values) and address.

## Report history

Every save keeps the report's name, description and content as a revision, with who saved it and
when. People who can edit a report open **Versions** in the pane below it to see its revisions,
compare one with the current revision, and **Restore** it.

- **Restore is a save.** The old content becomes a new revision; nothing is overwritten, so a
  restore can itself be undone the same way. It is checked against the model as it is now and the
  restorer's column access, so a revision using a field the model lost, or a column hidden from
  you, can't come back. Save or discard unsaved edits first.
- **Who sees it.** Anyone with edit on the report, wherever it is. History moves with the report:
  publishing a report from My reports shares its earlier drafts with the new folder's editors.
  Duplicate it instead to start a clean history.
- **How much is kept.** The last 50 revisions per report, the current one included
  (`QUACKUI_REPORT_REVISIONS`, 1 to 1000). Older ones are dropped when the report is next saved, so
  a lower limit applies at each report's next save. Images a kept revision uses are kept with it
  and don't count toward the report's image limits.
- **Audit log.** Restores are recorded with the restored and new revision numbers.

## Export and print

Every table, crosstab and chart can be downloaded as **CSV** or **Excel** from its menu, and a
whole report as **Excel** (one sheet per data block, plus an Information sheet) or **PDF** from the
Home ribbon. A finished run exports the same way, from the results it stored, without running a
query. **Print** prints what is on screen with the browser's print dialog.

- Exports hold what you may see: your row and column security apply, and the file says when your rows
  are limited or columns masked. Masked values are `•••`.
- A live export runs the report's queries again, so it can be newer than the screen; the file
  states when its data was computed. Export uses your unsaved changes, prompt answers and drill.
- Every row the query returns is exported, not only the visible page. A file that holds less (the
  query row cap, Excel's sheet limits, the PDF row limit) says so when it downloads; a CSV that is
  cut is named `…-incomplete.csv`.
- Text that a spreadsheet could run as a formula (`=`, `+`, `-`, `@`, …) starts with an apostrophe
  in CSV; Excel files store it as plain text and hold no formulas.
- PDFs hold every tab, with its text and images. They are drawn by the internal `renderer` service
  (headless Chromium). It has no published port and no access to the database or your data folder,
  and loads nothing from the network: a report's images are sent with the job, which is at most 96 MB
  (`QUACKUI_RENDERER_MAX_MB`). If it is
  down, PDF export says so and Excel and CSV keep working. Chromium's sandbox stays on; it needs
  user namespaces, so the renderer container runs without Docker's default AppArmor profile
  unless `QUACKUI_RENDERER_APPARMOR` names a host profile that allows them.

Limits are set with `QUACKUI_EXPORT_*` in [`.env.example`](.env.example).

## Delivery and alerts

A schedule can send each run's results by email, to Slack or to a webhook, always or only when a
value meets a condition. Editors can also **Send** a finished run by hand.

1. Set `QUACKUI_PUBLIC_URL` (messages link to it) and `QUACKUI_SECRET_KEY`
   (`openssl rand -base64 32`), and restart.
2. An admin adds destinations in **File › Destinations** and tests them.
3. Editors add deliveries and an alert to a schedule, from the report's Schedules pane.

**Secret key.** Destination passwords, tokens and webhook addresses are encrypted with
`QUACKUI_SECRET_KEY` and can't be read back. Back the key up apart from the database: a lost or
changed key makes every destination fail until its secrets are entered again.

**Destinations**

- **Email**: one SMTP server with TLS, required STARTTLS, or neither (then without a username or
  password). Certificates are always verified. A destination can be limited to recipient domains.
- **Slack**: a bot token with the `chat:write` and `files:write` scopes. Invite the bot to each
  channel it posts to.
- **Webhook**: an HTTPS address on the public internet. Redirects aren't followed. A host on a
  private network must be listed in `QUACKUI_DELIVERY_ALLOWED_HOSTS`; it still needs HTTPS with a
  verified certificate. For an internal certificate authority, mount its certificate into the `api`
  container and set `NODE_EXTRA_CA_CERTS` to its path there (a Compose override file will do).

**Verifying a webhook.** Each request has `X-QuackUI-Delivery` (the same on every retry, so it can
be used to drop duplicates), `X-QuackUI-Timestamp` (Unix seconds) and `X-QuackUI-Signature`. Check
the signature against the raw body, and refuse old timestamps:

```js
const expected =
  "sha256=" + createHmac("sha256", signingSecret).update(`${timestamp}.${rawBody}`).digest("hex");
const ok =
  signature.length === expected.length &&
  timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
```

**Who owns a schedule.** A scheduled run sees what its owner may see, and the owner is whoever saved
it last. Editing someone else's schedule makes you the owner of its alert and deliveries too.

**Who gets data.** Access is checked again before every attempt, including retries.

- An address of a QuackUI account gets results only if that account may see the run; otherwise it
  gets a link that needs sign-in. An account linked to single sign-on must also have that address
  verified by the provider.
- Without row security on the model, or a field on a protected column, any other address, Slack channel or webhook gets results.
- With either, only eligible accounts do. Everyone else gets a link, and nothing at all from
  an alert, because its arrival would give the answer away.

**Alerts** watch one number in one block: any row, cell or point can meet the condition. _When it
becomes met_ sends on the change from not met to met. Saving the report, or the schedule's alert or
answers, starts afresh, so a condition that is still met sends again. If the block fails or its data
is incomplete, the alert isn't evaluated, and recipients who asked for failure notices are told.

A failed send is retried for about two and a half hours; the run's **Deliveries** tab shows every
attempt and has Retry. Limits are set with `QUACKUI_DELIVERY_*` in [`.env.example`](.env.example).

## Forgotten passwords

With mail set up, people who forget their password can get a reset link from the sign-in page.

1. Set `QUACKUI_PUBLIC_URL` and `QUACKUI_SECRET_KEY` and add an email destination, as for
   [delivery](#delivery-and-alerts). Use HTTPS and a mail server with TLS: whoever reads the link can
   use it.
2. In **File › Destinations**, select it and choose **Use for password resets**. Only one
   destination can be chosen; disabling it, or choosing **Stop using**, stops offering resets.

A link works once, for one hour, and only for an active account that has a password and may sign in
with it; people who only use single sign-on get none. The answer is the same for every address.
Requests are limited to 3 per address and 20 per client IP in 15 minutes. A reset signs the account
out everywhere, revokes its API tokens and lifts its failed sign-in limit. Requests and resets are in
the audit log.

## Audit log

**File › Audit log** shows admins who did what and when: sign-ins (refused ones too), changes to
users, API tokens, groups, grants, row and column security, edits to reports, folders, models, sources, schedules and
destinations, exports, deliveries, share links and their views, and embedding apps and embedded views. Entries can be filtered and exported as CSV, and the export
is recorded too.

- **What an entry holds.** The time, the person (and the API token, if one was used), the action, the item, the client's IP address and
  what changed, such as a role from viewer to editor or the values of a row rule. It never holds
  passwords, tokens, secrets, report or model definitions, query results or prompt answers.
- **What isn't recorded.** Looking at reports, running them (see **File › Runs**), refused requests
  other than sign-ins and share link passwords, and anything before the upgrade that added the log.
- **If an entry can't be stored**, the change it describes isn't made. A message already sent and a
  refused sign-in stand, and the problem is in the API's log.
- **Retention.** Entries are kept for 365 days unless an admin chooses otherwise, from 30 to 3650
  days or forever. Older ones are deleted hourly. Changing it is recorded.
- **Personal data.** Entries hold names, email addresses, IP addresses and, for refused sign-ins,
  whatever was typed as the email. They outlive the accounts they name. Choose a retention that fits
  your policy, and treat exported files accordingly.
- **Limits.** The app can't change or delete single entries, but anyone with access to the database
  can. Copy exports elsewhere if you need evidence that an administrator can't touch.

## Monitoring

The API serves [Prometheus](https://prometheus.io) metrics at `/metrics` on its own port. It is
outside `/api`, so the web service never forwards it: browsers and anyone else reaching QuackUI's
public port can't see it.

- **Scraping.** Run Prometheus on the compose network (or attach it to `quackui_default`) and scrape
  `api:3000/metrics`. Each API instance reports its own counters.
- **A token.** Set `QUACKUI_METRICS_TOKEN` (at least 16 characters) to require
  `Authorization: Bearer <token>` (in Prometheus, `authorization: { credentials: <token> }`).
  Sign-ins and API tokens don't open it. Set a token whenever the API port is reachable from outside,
  for example with the dev stack (`compose.dev.yml` publishes port 3000).
- **Turning it off.** `QUACKUI_METRICS=false` makes `/metrics` answer 404.
- **What's there.** API requests by method, route pattern and status, with latency and requests in
  flight; DuckDB query executions by outcome, their duration and time spent waiting for a slot, and
  slots in use and waiting; result-cache hits, misses, writes and evictions, with its entries and
  bytes; report runs by trigger and final status, with durations, and runs queued or running;
  delivery attempts by destination type and outcome, and deliveries pending; plus process CPU,
  memory and start time. Every family starts with `quackui_` (or `process_`); see the HELP lines.
- **Labels.** Labels only hold route patterns (`/api/reports/:id`, never an id), methods, status
  codes and named outcomes. No ids, names, email addresses, SQL or error text.
- **Shared gauges.** Cache size, active runs and pending deliveries come from the database and are
  the same for every instance; aggregate them with `max()`. If the database doesn't answer within
  two seconds the scrape still succeeds, without them, and `quackui_metrics_database_up` is 0.

## Development

See [`AGENTS.md`](AGENTS.md).

## Contributing

The best contribution you can make is telling me what isn't working. Report bugs, add screenshots,
describe the scenario you were in, and point out ideas that don't work well in practice, all on the
[GitHub Issues](https://github.com/markwylde/quackui/issues) tab. That shows me which parts of
QuackUI people use the most and most want fixed.

QuackUI does not accept pull requests. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for more, including
how to build from source.
