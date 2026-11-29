/** User attributes: their definitions, and the values single sign-on claims give (D6–D8). */
import {
  type AttributeKind,
  attributeValuesOfClaim,
  canonicalAttributeValues,
  type FilterValue,
} from "@quackui/shared";
import type { SQL } from "bun";
import { type AuditActor, type AuditInput, recordAudit, valueDetails } from "../audit/record.ts";
import { log } from "../log.ts";
import { parseJson } from "../sources/repo.ts";

export type AttributeDef = {
  id: string;
  name: string;
  kind: AttributeKind;
  claim: string | null;
};

export async function attributesById(sql: SQL): Promise<Map<string, AttributeDef>> {
  const rows: AttributeDef[] = await sql`
    SELECT id, name::text AS name, kind, claim FROM user_attributes`;
  return new Map(rows.map((a) => [a.id, a]));
}

export const attributeNames = (attributes: ReadonlyMap<string, AttributeDef>) =>
  new Map([...attributes.values()].map((a) => [a.id, a.name]));

/** The provider configuration mapped values come from. */
export type ClaimOrigin = { issuer: string; clientId: string };

export async function storedValues(
  sql: SQL,
  attributeId: string,
  userId: string,
): Promise<FilterValue[]> {
  const [r]: { vals: unknown }[] = await sql`
    SELECT vals FROM user_attribute_values
    WHERE attribute_id = ${attributeId} AND user_id = ${userId}`;
  return (parseJson<FilterValue[]>(r?.vals) ?? []) as FilterValue[];
}

/** Store canonical values (none removes the row). */
export async function storeValues(
  tx: SQL,
  attributeId: string,
  userId: string,
  values: FilterValue[],
  origin: ClaimOrigin | null,
) {
  if (!values.length) {
    await tx`DELETE FROM user_attribute_values
      WHERE attribute_id = ${attributeId} AND user_id = ${userId}`;
    return;
  }
  await tx`
    INSERT INTO user_attribute_values (attribute_id, user_id, vals, issuer, client_id)
    VALUES (${attributeId}, ${userId}, ${JSON.stringify(values)}::text::jsonb,
      ${origin?.issuer ?? null}, ${origin?.clientId ?? null})
    ON CONFLICT (attribute_id, user_id) DO UPDATE SET vals = EXCLUDED.vals,
      issuer = EXCLUDED.issuer, client_id = EXCLUDED.client_id, updated_at = now()`;
}

export const sameValues = (a: FilterValue[], b: FilterValue[]) =>
  Bun.deepEquals(canonicalAttributeValues(a), canonicalAttributeValues(b));

/** The audit entry of a user's values changing. */
export const valuesEntry = (
  user: { id: string; email: string },
  attribute: Pick<AttributeDef, "id" | "name">,
  from: FilterValue[],
  to: FilterValue[],
): AuditInput => ({
  action: "user.attributes",
  target: { type: "user", id: user.id, name: user.email },
  details: {
    attribute: attribute.name,
    attributeId: attribute.id,
    changes: { values: { from: valueDetails(from), to: valueDetails(to) } },
  },
});

/** Claim names that mapped attributes read. */
export async function mappedClaims(sql: SQL): Promise<string[]> {
  const rows: { claim: string }[] = await sql`
    SELECT DISTINCT claim FROM user_attributes WHERE claim IS NOT NULL`;
  return rows.map((r) => r.claim);
}

/** The database's time, as text so no precision is lost. */
export async function databaseTime(sql: SQL): Promise<string> {
  const [r]: { t: string }[] = await sql`SELECT clock_timestamp()::text AS t`;
  if (!r) throw new Error("no database time");
  return r.t;
}

export type AttributeSync = {
  user: { id: string; email: string };
  issuer: string;
  subject: string;
  clientId: string;
  /** Raw claims by name; a claim that isn't a key is absent. */
  claims: ReadonlyMap<string, unknown>;
  /** The database's time before the claims were read. */
  claimsAt: string;
  actor: AuditActor;
  ip: string | null;
};

/**
 * Make the user's values of every mapped attribute match the claims, in the sign-in's
 * transaction, holding the user's row lock. Answers false, having changed nothing that will be
 * kept, when the claims would change values but were read before a newer change of them: the
 * caller must refuse the sign-in.
 */
export async function syncAttributes(tx: SQL, input: AttributeSync): Promise<boolean> {
  const { user, issuer, subject } = input;
  const mapped: (AttributeDef & { superseded: boolean })[] = await tx`
    SELECT id, name::text AS name, kind, claim,
      claim_changed_at > ${input.claimsAt}::timestamptz AS superseded
    FROM user_attributes WHERE claim IS NOT NULL ORDER BY id FOR SHARE`;
  const [identity]: { superseded: boolean }[] = await tx`
    SELECT coalesce(attributes_synced_at > ${input.claimsAt}::timestamptz, false) AS superseded
    FROM user_identities WHERE issuer = ${issuer} AND subject = ${subject}`;
  for (const a of mapped) {
    const raw = input.claims.get(a.claim as string);
    let values = attributeValuesOfClaim(a.kind, raw);
    if (values === null) {
      log.warn("oidc claim can't be used for a user attribute; removing its values", {
        attribute: a.name,
        claim: a.claim,
      });
      values = [];
    }
    const before = await storedValues(tx, a.id, user.id);
    if (sameValues(before, values)) {
      // Same values, possibly from another client of the same issuer: they are this one's now.
      await storeValues(tx, a.id, user.id, values, { issuer, clientId: input.clientId });
      continue;
    }
    if (a.superseded || !identity || identity.superseded) return false;
    await storeValues(tx, a.id, user.id, values, { issuer, clientId: input.clientId });
    await recordAudit(tx, input.actor, valuesEntry(user, a, before, values), input.ip);
  }
  // Also when nothing changed: an older callback must not bring back what this one found gone.
  if (mapped.length)
    await tx`UPDATE user_identities SET attributes_synced_at = clock_timestamp()
      WHERE issuer = ${issuer} AND subject = ${subject}`;
  return true;
}

/**
 * At startup: remove claim values that didn't come from the configured provider, all of them
 * when single sign-on is off. Nothing could refresh them.
 */
export async function reconcileAttributeValues(
  sql: SQL,
  origin: ClaimOrigin | null,
): Promise<number> {
  const stale: { user_id: string }[] = await sql`
    SELECT DISTINCT user_id FROM user_attribute_values
    WHERE issuer IS NOT NULL AND (${origin === null}::boolean
      OR issuer <> ${origin?.issuer ?? ""} OR client_id <> ${origin?.clientId ?? ""})`;
  let removed = 0;
  for (const { user_id } of stale) {
    await sql.begin(async (tx) => {
      const [user]: { id: string; email: string }[] = await tx`
        SELECT id, email::text AS email FROM users WHERE id = ${user_id} FOR UPDATE`;
      if (!user) return;
      const gone: { attribute_id: string; name: string; vals: unknown }[] = await tx`
        DELETE FROM user_attribute_values v USING user_attributes a
        WHERE a.id = v.attribute_id AND v.user_id = ${user_id} AND v.issuer IS NOT NULL
          AND (${origin === null}::boolean OR v.issuer <> ${origin?.issuer ?? ""}
            OR v.client_id <> ${origin?.clientId ?? ""})
        RETURNING v.attribute_id, a.name::text AS name, v.vals`;
      for (const g of gone)
        await recordAudit(
          tx,
          { kind: "system", name: "Startup" },
          valuesEntry(
            user,
            { id: g.attribute_id, name: g.name },
            (parseJson<FilterValue[]>(g.vals) ?? []) as FilterValue[],
            [],
          ),
        );
      if (gone.length)
        await tx`UPDATE user_identities SET attributes_synced_at = clock_timestamp()
          WHERE user_id = ${user_id}`;
      removed += gone.length;
    });
  }
  if (removed) log.info("removed attribute values of another provider configuration", { removed });
  return removed;
}
