# Design

## Context

`rowAccessFor` (`apps/api/src/access/rows.ts`) reads settings, rules and memberships in one SQL statement, builds a canonical `RowFilter` of concrete values and derives the access key from it. The filter is the compiler's required input and part of the result cache key. Rules are stored as JSON conditions in `model_row_rules`. SSO group memberships are synced in `signInTx`, in the sign-in's transaction.

## Goals / Non-Goals

**Goals:** concrete values before the compiler, so enforcement is unchanged; every doubt means fewer rows.

**Non-Goals:** see the proposal's out of scope list.

## Decisions

**D1. Attributes are typed and referenced by id.** `user_attributes(id, name citext unique, kind, claim, ...)` and `user_attribute_values(attribute_id, user_id, vals jsonb, issuer, ...)`. Kind is fixed at creation. Renaming never affects rules. Values are a JSON list that fits the kind; no row means no values. Kinds are the dimension kinds a rule can use, and a condition's attribute must have exactly its dimension's kind, so no value is converted at query time. Number attributes hold safe integers only: fractions are bound as doubles and can't be compared exactly, and access keyed on a fraction has no known use.

**D2. A stored condition has `values` or `attribute`, never both.** `RowCondition` stays the concrete form, the only one `RowFilter` and the compiler accept; the new `RowRuleCondition` union is what rules store and the API returns. TypeScript then rejects passing an unresolved condition to the compiler. A version without this change reading an attribute condition throws while building the filter, which refuses the query.

**D3. Resolution happens in `rowAccessFor`, in the same statement** as rules and memberships, so a request never mixes two states. Each of the user's rules resolves to concrete conditions. If any condition's attribute is missing, of another kind, has no values, or has any value that doesn't fit, the whole rule is dropped for that user: it can match no row. Dropping also removes its dimensions from reachability, which only avoids a needless refusal: the remaining rules are all still enforced. With every rule dropped the filter is `none`, also for open reference data. A dropped rule's bindings aren't checked against the version, since it selects nothing. Open reference data keeps its meaning, public to anyone with an applicable rule: a table must be marked open before a newly applicable, unreachable rule can make its values listed in full.

**D4. Invalidation is by value, not by event.** The resolved filter feeds the result cache key and the access key, as group changes already do, so a changed attribute gives a new key at the next request, and nothing has to be purged. Restoring the earlier values restores the earlier key, as rejoining a group does. Bumping `policy_revision` on value changes was rejected: every sign-in of any user would hide everyone's history. Editing a rule still bumps it. An attribute's kind can't change and its mapping only changes values, so no other revision is needed.

**D5. Claims map in the database, not the environment.** `claim` is a property of the attribute that an admin sets, unlike the group map. Groups exist without SSO and one map covers several; an attribute has at most one claim, and admins already control rules, so a restart buys nothing. Only top-level claim names, looked up as own properties, are supported, so namespaced names such as `https://example.com/region` work unescaped.

**D6. Manual or mapped, not both.** Values of a mapped attribute can't be set by hand (409 `attribute_mapped`), so what an admin sees is what the provider said. An empty list is accepted, so an admin can revoke a stale value before the next sign-in. Changing `claim`, in any direction, deletes all the attribute's values in the same transaction, so values from another origin never survive. Each mapped value row records the issuer and client id it came from.

**D7. Sign-in sync.** `OidcService.complete` takes the mapped claim names, includes them in the decision to call UserInfo, and returns each claim's raw value (the ID token's whenever it has the claim at all, even `null` or unusable, otherwise UserInfo's of the same subject). A claim the attribute was not mapped to when the code was exchanged counts as absent, so a mapping edited in flight never takes another claim's value. In `signInTx`, after the group sync, mapped attributes are re-read `FOR SHARE` in id order and each is set from its claim. The `email` claim counts only with its verified mark, taken from one source as for sign-in and used as sent; an ID token `email` that is no text means no values. A string, number or boolean, or a list of them, is converted to the kind: numbers also from decimal strings, booleans also from `true`/`false`. Duplicates are removed. An absent claim, `null`, `""` or an empty list means no values. Anything else that can't be used in full (an object, one bad item, over 1,000 values) means no values and a warning naming the attribute and claim but not the value. Partial use was rejected as silently misleading. Numbers must be safe integers; strings must be plain decimal integers (`-?(0|[1-9][0-9]*)`). Text is used exactly, at most 1,000 characters, and must be storable (no NUL or lone surrogates), so a claim can't make the sign-in fail.

**Superseded callbacks.** Two callbacks of one identity can commit in the other order than they read claims. The callback notes the database time before the code exchange; every sign-in that syncs mapped attributes, even one that finds nothing to change, stores the time, under the user lock, as the identity's `attributes_synced_at`. If a callback's claims would change values and it began before that time, the sign-in is refused as failed and nothing is applied; signing in again reads fresh claims. Claims that agree with the stored values are never refused, so concurrent first sign-ins still both succeed. Any admin revocation of a mapped value, and any change of an attribute's mapping, also moves the time for the affected identities.

Locks are taken in one order everywhere: user row, then attribute rows by id. An edit locks the editing admin's row `FOR KEY SHARE` first, as writing `updated_by` would lock it later. Setting a value locks the user `FOR UPDATE` and the attribute `FOR SHARE`; changing or deleting an attribute locks it `FOR UPDATE`.

**D8. Startup reconciliation.** Values of mapped attributes whose issuer or client id isn't the configured one are deleted at startup, all of them when SSO is off: nobody could refresh them. Each user's removal is one transaction with its audit entry. Changed scopes take effect at each user's next sign-in. Group memberships survive SSO being turned off because an admin can edit them; mapped values can't be edited.

**D9. Deleting an attribute** used by any rule is refused with 409 `attribute_in_use`, naming models and groups. Delete and rule writes both take the row security lock, so a rule can't be saved on a vanishing attribute. Rules reference attributes inside JSON, so there is no foreign key; if one is missing anyway, D3 drops the rule.

**D10. Model saves.** A rebind that changes a dimension's kind already refuses rules whose values don't fit. For an attribute condition the new kind must equal the attribute's.

**D11. API.** Both rule condition forms and the rule request are strict objects, so a request mixing forms is refused instead of one form silently winning. Token access follows group membership, which is also authorization and mints no credential.

**D11a. Routes.** `GET/POST /api/attributes`, `PATCH/DELETE /api/attributes/:id`, `GET /api/users/:id/attributes`, `PUT /api/users/:id/attributes/:attributeId` with `{ values }` (empty removes). All admin only, with `admin:read`/`admin:write` token scopes. The list returns the number of users with values and the models using it. Preview as user also returns `missingAttributes`, the attributes that drop one of the user's rules.

**D12. Audit.** `attribute.create`, `attribute.update`, `attribute.delete` and `user.attributes` (kind Access). Values are listed like row rule values: the first 20 and the count. SSO changes have the system as actor and are recorded only when values change; a changed claim mapping records how many users lost values. Rule entries name an attribute by name and id.

**D13. Query parameters.** SQL and parameters shown with results include the effective filter's values, as they do for fixed rules. They are the caller's own, or equal to them, because caches and run data are shared only between equal filters. The admin-only rule covers the attribute API.

## Risks / Trade-offs

- [Claims go stale between sign-ins, for tokens, schedules and password sign-ins] → Same as groups; documented, with disabling the account as the immediate stop.
- [Provider misconfiguration removes everyone's rows] → Intended, with warnings; values return at the next sign-in.
- [A user with a mapped attribute can edit that claim at the provider] → Documented: map only claims users can't change.
- [A large list per user gives long predicates] → Same 1,000 bound as fixed values.
- [Two users with the same values share results and runs] → Intended: equal effective filters mean equal rows.

## Migration Plan

Additive migration. Rolling back refuses queries of users with attribute rules rather than exposing rows; replace those rules first. Sign-ins under the older version don't refresh values, so before upgrading again change each mapping away and back, which clears them.
