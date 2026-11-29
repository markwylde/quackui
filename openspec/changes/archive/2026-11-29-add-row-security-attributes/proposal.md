# Proposal

## Why

Row rules list fixed values per group. Giving each person their own rows, such as one region per sales rep, needs one group and one rule per value. (Issue #68.)

## What Changes

- Admins define **user attributes**: a name, a kind (text, number, date or boolean) and where values come from. Each user may have up to 1,000 values of each.
- An attribute is either **manual** (admins set values per user) or **mapped to an OIDC claim** (set at each SSO sign-in, read-only in QuackUI).
- A row rule condition takes either fixed values, as now, or a user attribute: "Region is one of the user's `region`".
- A user without a value sees no rows through that rule.
- Attribute changes apply from the next request: the resolved values are part of the effective row filter, so result cache keys, access keys and run access follow them.
- Admins manage attributes in File › Attributes and values in File › Users, with matching API routes, token scopes and browser commands. Changes are audited.

## Out of scope

- Other operators, ranges, exclusions, default values, "all values" wildcards, and mixing fixed values and attributes in one condition. Two groups' rules already combine as a union.
- Attributes in column security, report filters, prompts or formulas.
- Nested claim paths, SCIM or other directory sync, and refreshing claims between sign-ins.
- Letting users see or edit their own attributes.

## Capabilities

### New Capabilities

- `user-attributes`: defining attributes, their values per user, and their administration.

### Modified Capabilities

- `row-level-security`: conditions may use an attribute; effective filter, rule validity, access key and administration cover it.
- `single-sign-on`: attribute values from claims.
- `audit-log`: attribute and value changes are recorded.

## Impact

- A new Postgres migration: attributes and values. Existing rules are unchanged.
- `packages/shared`, `apps/api` (access, auth, audit, users), `apps/web` (Attributes page, Users preview, Row security editor, browser commands). `packages/query` is unchanged: it still receives concrete values.
- No behaviour changes until an admin uses an attribute in a rule.
