/** Admin routes for user attributes and their values (add-row-security-attributes). */
import {
  attributeValueFits,
  CreateAttributeRequestSchema,
  canonicalAttributeValues,
  PutAttributeValuesRequestSchema,
  UpdateAttributeRequestSchema,
  type UserAttribute,
  type UserAttributesResponse,
} from "@quackui/shared";
import type { SQL } from "bun";
import { changesOf } from "../audit/record.ts";
import { type Ctx, errors, type Handler, HttpError, json } from "../http.ts";
import { parseJson, UUID_RE } from "../sources/repo.ts";
import {
  type AttributeDef,
  sameValues,
  storedValues,
  storeValues,
  valuesEntry,
} from "./attributes.ts";
import { conditionsOf } from "./rows.ts";
import { lockRowSecurity } from "./rowsecurity.ts";

function uuidParam(params: Record<string, string>, key: string, what: string): string {
  const id = params[key] ?? "";
  if (!UUID_RE.test(id)) throw errors.notFound(`${what} not found`);
  return id.toLowerCase();
}

const nameTaken = () => errors.conflict("An attribute with that name already exists");
const isUniqueViolation = (err: unknown) => {
  const e = err as { errno?: string; code?: string };
  return e?.errno === "23505" || e?.code === "23505";
};

type RuleUse = { model_id: string; model: string; grp: string; conditions: unknown };

/** The rules that use each attribute, by attribute id. */
async function usesOf(sql: SQL): Promise<Map<string, RuleUse[]>> {
  const rows: RuleUse[] = await sql`
    SELECT r.model_id, m.name::text AS model, g.name::text AS grp, r.conditions
    FROM model_row_rules r JOIN models m ON m.id = r.model_id JOIN groups g ON g.id = r.group_id
    WHERE NOT r.unrestricted ORDER BY m.name, g.name`;
  const out = new Map<string, RuleUse[]>();
  for (const r of rows) {
    const ids = new Set(
      conditionsOf(r.conditions).flatMap((c) => ("attribute" in c ? [c.attribute] : [])),
    );
    for (const id of ids) out.set(id, [...(out.get(id) ?? []), r]);
  }
  return out;
}

async function listAttributes(sql: SQL): Promise<UserAttribute[]> {
  const rows: (AttributeDef & { users: number; created_at: Date })[] = await sql`
    SELECT a.id, a.name::text AS name, a.kind, a.claim, a.created_at,
      (SELECT count(*)::int FROM user_attribute_values v WHERE v.attribute_id = a.id) AS users
    FROM user_attributes a ORDER BY a.name`;
  const uses = await usesOf(sql);
  return rows.map((a) => ({
    id: a.id,
    name: a.name,
    kind: a.kind,
    claim: a.claim,
    userCount: a.users,
    models: [
      ...new Map(
        (uses.get(a.id) ?? []).map((u) => [u.model_id, { id: u.model_id, name: u.model }]),
      ).values(),
    ],
    createdAt: a.created_at.toISOString(),
  }));
}

async function attributeDto(sql: SQL, id: string): Promise<UserAttribute> {
  const a = (await listAttributes(sql)).find((x) => x.id === id);
  if (!a) throw errors.notFound("Attribute not found");
  return a;
}

async function userAttributes(sql: SQL, userId: string): Promise<UserAttributesResponse> {
  const rows: (AttributeDef & { vals: unknown })[] = await sql`
    SELECT a.id, a.name::text AS name, a.kind, a.claim, v.vals
    FROM user_attributes a
    LEFT JOIN user_attribute_values v ON v.attribute_id = a.id AND v.user_id = ${userId}
    ORDER BY a.name`;
  return {
    attributes: rows.map((a) => ({
      attributeId: a.id,
      name: a.name,
      kind: a.kind,
      claim: a.claim,
      values: parseJson(a.vals) ?? [],
    })),
  };
}

const target = (id: string, name: string) => ({ type: "attribute", id, name });
const userIdOf = (ctx: Ctx) => ctx.user?.id ?? null;

export function attributeRoutes(handler: Handler) {
  return {
    "/api/attributes": {
      GET: handler({ access: "admin" }, async (ctx) => ({
        attributes: await listAttributes(ctx.deps.sql),
      })),
      POST: handler({ access: "admin", body: CreateAttributeRequestSchema }, async (ctx, body) => {
        const { sql } = ctx.deps;
        const claim = body.claim ?? null;
        try {
          const id = await sql.begin(async (tx) => {
            const [a]: { id: string }[] = await tx`
              INSERT INTO user_attributes (name, kind, claim, updated_by)
              VALUES (${body.name}, ${body.kind}, ${claim}, ${userIdOf(ctx)}) RETURNING id`;
            if (!a) throw new Error("attribute not created");
            await ctx.audit(tx, {
              action: "attribute.create",
              target: target(a.id, body.name),
              details: { kind: body.kind, claim },
            });
            return a.id;
          });
          return json({ attribute: await attributeDto(sql, id) }, { status: 201 });
        } catch (err) {
          if (isUniqueViolation(err)) throw nameTaken();
          throw err;
        }
      }),
    },

    "/api/attributes/:id": {
      PATCH: handler({ access: "admin", body: UpdateAttributeRequestSchema }, async (ctx, body) => {
        const id = uuidParam(ctx.params, "id", "Attribute");
        const { sql } = ctx.deps;
        try {
          await sql.begin(async (tx) => {
            // `updated_by` locks this user's row; take it first, as everything else does (D7).
            await tx`SELECT 1 FROM users WHERE id = ${userIdOf(ctx)} FOR KEY SHARE`;
            const [cur]: AttributeDef[] = await tx`
              SELECT id, name::text AS name, kind, claim FROM user_attributes
              WHERE id = ${id} FOR UPDATE`;
            if (!cur) throw errors.notFound("Attribute not found");
            const name = body.name ?? cur.name;
            const claim = body.claim === undefined ? cur.claim : body.claim;
            const changes = changesOf({ name: cur.name, claim: cur.claim }, { name, claim });
            if (!changes) return;
            await tx`UPDATE user_attributes SET name = ${name}, updated_by = ${userIdOf(ctx)},
              updated_at = now() WHERE id = ${id}`;
            let removed = 0;
            if (claim !== cur.claim) {
              // Values from another origin never survive (D6).
              const gone = await tx`
                DELETE FROM user_attribute_values WHERE attribute_id = ${id} RETURNING 1`;
              removed = gone.length;
              await tx`UPDATE user_attributes SET claim = ${claim},
                claim_changed_at = clock_timestamp() WHERE id = ${id}`;
            }
            await ctx.audit(tx, {
              action: "attribute.update",
              target: target(id, cur.name),
              details: { changes, ...(claim !== cur.claim && { usersCleared: removed }) },
            });
          });
        } catch (err) {
          if (isUniqueViolation(err)) throw nameTaken();
          throw err;
        }
        return { attribute: await attributeDto(sql, id) };
      }),
      DELETE: handler({ access: "admin" }, async (ctx) => {
        const id = uuidParam(ctx.params, "id", "Attribute");
        await ctx.deps.sql.begin(async (tx) => {
          // Rule saves take this too, so none can refer to the attribute meanwhile (D9).
          await lockRowSecurity(tx);
          const [cur]: AttributeDef[] = await tx`
            SELECT id, name::text AS name, kind, claim FROM user_attributes
            WHERE id = ${id} FOR UPDATE`;
          if (!cur) throw errors.notFound("Attribute not found");
          const uses = (await usesOf(tx)).get(id) ?? [];
          if (uses.length)
            throw new HttpError(
              409,
              "attribute_in_use",
              `Row rules use this attribute: ${uses.map((u) => `${u.model} (${u.grp})`).join(", ")}`,
              { uses: uses.map((u) => ({ model: u.model, group: u.grp })) },
            );
          const gone = await tx`
            DELETE FROM user_attribute_values WHERE attribute_id = ${id} RETURNING 1`;
          await tx`DELETE FROM user_attributes WHERE id = ${id}`;
          await ctx.audit(tx, {
            action: "attribute.delete",
            target: target(id, cur.name),
            details: { kind: cur.kind, claim: cur.claim, usersCleared: gone.length },
          });
        });
      }),
    },

    "/api/users/:id/attributes": {
      GET: handler({ access: "admin" }, async (ctx) => {
        const id = uuidParam(ctx.params, "id", "User");
        const [u] = await ctx.deps.sql`SELECT 1 FROM users WHERE id = ${id}`;
        if (!u) throw errors.notFound("User not found");
        return userAttributes(ctx.deps.sql, id);
      }),
    },

    "/api/users/:id/attributes/:attributeId": {
      PUT: handler(
        { access: "admin", body: PutAttributeValuesRequestSchema },
        async (ctx, body) => {
          const id = uuidParam(ctx.params, "id", "User");
          const attributeId = uuidParam(ctx.params, "attributeId", "Attribute");
          const { sql } = ctx.deps;
          await sql.begin(async (tx) => {
            // User, then attribute: the order sign-ins lock in.
            const [user]: { id: string; email: string }[] = await tx`
              SELECT id, email::text AS email FROM users WHERE id = ${id} FOR UPDATE`;
            if (!user) throw errors.notFound("User not found");
            const [a]: AttributeDef[] = await tx`
              SELECT id, name::text AS name, kind, claim FROM user_attributes
              WHERE id = ${attributeId} FOR SHARE`;
            if (!a) throw errors.notFound("Attribute not found");
            const wrong = body.values.find((v) => !attributeValueFits(a.kind, v));
            if (wrong !== undefined)
              throw new HttpError(
                400,
                "bad_attribute_value",
                `${JSON.stringify(wrong)} isn't a ${a.kind} value that "${a.name}" can have`,
              );
            const values = canonicalAttributeValues(body.values);
            if (a.claim !== null) {
              if (values.length)
                throw new HttpError(
                  409,
                  "attribute_mapped",
                  `Single sign-on sets "${a.name}"; its values can only be removed here`,
                );
              // A sign-in that has already read its claims must not bring the values back.
              await tx`UPDATE user_identities SET attributes_synced_at = clock_timestamp()
                WHERE user_id = ${id}`;
            }
            const before = await storedValues(tx, attributeId, id);
            if (sameValues(before, values)) return;
            await storeValues(tx, attributeId, id, values, null);
            await ctx.audit(tx, valuesEntry(user, a, before, values));
          });
          return userAttributes(sql, id);
        },
      ),
    },
  };
}
