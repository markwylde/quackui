/** Admin routes for row-level security on a model (add-row-level-security). */
import {
  type ModelDefinition,
  PutRowRuleRequestSchema,
  PutRowSecurityRequestSchema,
  type RowPreviewResponse,
  type RowRuleCondition,
  type RowSecurityResponse,
  refKey,
  rowValueFits,
} from "@quackui/shared";
import type { SQL } from "bun";
import { changesOf, listChanges, ruleDetails } from "../audit/record.ts";
import { type Ctx, errors, type Handler, HttpError } from "../http.ts";
import { UUID_RE } from "../sources/repo.ts";
import { attributeNames, attributesById } from "./attributes.ts";
import { conditionsOf, modelSnapshot, rowAccess, rowSettings } from "./rows.ts";
import {
  bumpRevision,
  guardOverlaps,
  lockRowSecurity,
  overlapDetails,
  overlapsOf,
  rowWarnings,
  ruleDto,
  rulesOf,
} from "./rowsecurity.ts";

function uuidParam(params: Record<string, string>, key: string, what: string): string {
  const id = params[key] ?? "";
  if (!UUID_RE.test(id)) throw errors.notFound(`${what} not found`);
  return id.toLowerCase();
}

async function currentDefinition(sql: SQL, modelId: string): Promise<ModelDefinition> {
  const snap = await modelSnapshot(sql, modelId);
  if (!snap) throw errors.notFound("Model not found");
  return snap.definition;
}

export async function rowSecurityOf(sql: SQL, modelId: string): Promise<RowSecurityResponse> {
  const def = await currentDefinition(sql, modelId);
  const settings = await rowSettings(sql, modelId);
  const rules = await rulesOf(sql, modelId);
  const overlaps = await overlapsOf(sql, modelId);
  return {
    enabled: settings.enabled,
    openTables: settings.openTables,
    policyRevision: settings.revision,
    rules: rules.map((r) => ruleDto(def, r)),
    overlaps: {
      acknowledged: overlaps.filter((o) => o.acknowledgedAt),
      pending: overlaps.filter((o) => !o.acknowledgedAt),
    },
    warnings: rowWarnings(def, rules),
  };
}

/** A group's rule as stored, for audit details. Only rule writes (under the lock) change it. */
async function storedRule(tx: SQL, modelId: string, groupId: string) {
  const [r]: { unrestricted: boolean; conditions: unknown }[] = await tx`
    SELECT unrestricted, conditions FROM model_row_rules
    WHERE model_id = ${modelId} AND group_id = ${groupId}`;
  return r ? { unrestricted: r.unrestricted, conditions: conditionsOf(r.conditions) } : null;
}

const userId = (ctx: Ctx) => ctx.user?.id ?? null;

export function rowSecurityRoutes(handler: Handler) {
  return {
    "/api/models/:id/row-security": {
      GET: handler({ access: "admin" }, async (ctx) =>
        rowSecurityOf(ctx.deps.sql, uuidParam(ctx.params, "id", "Model")),
      ),
      PUT: handler({ access: "admin", body: PutRowSecurityRequestSchema }, async (ctx, body) => {
        const id = uuidParam(ctx.params, "id", "Model");
        const { sql } = ctx.deps;
        await sql.begin(async (tx) => {
          await lockRowSecurity(tx);
          const [m]: { name: string }[] = await tx`
            SELECT name::text AS name FROM models WHERE id = ${id} FOR UPDATE`;
          if (!m) throw errors.notFound("Model not found");
          const def = await currentDefinition(tx, id);
          const before = await rowSettings(tx, id);
          const roles = new Map(def.tables.map((t) => [refKey(t.ref), t.role]));
          const isOpenable = (k: string) => roles.get(k) === "dimension";
          // Kept tables the current version no longer has as dimensions just drop out.
          const openTables = [
            ...new Set(body.openTables ?? before.openTables.filter(isOpenable)),
          ].sort();
          const bad = openTables.filter((k) => !isOpenable(k));
          if (bad.length)
            throw new HttpError(
              400,
              "bad_open_table",
              "Only dimension tables of the model can be open reference data",
              { tables: bad },
            );
          const enabled = body.enabled ?? before.enabled;
          const changed =
            before.enabled !== enabled ||
            JSON.stringify(before.openTables.slice().sort()) !== JSON.stringify(openTables);
          if (!changed) return;
          await bumpRevision(tx, id, userId(ctx));
          await tx`UPDATE model_row_security SET enabled = ${enabled},
            open_tables = ${JSON.stringify(openTables)}::jsonb WHERE model_id = ${id}`;
          // Both ways: turning security off makes this model an unrestricted path to tables
          // another secured model reads.
          const acked = await guardOverlaps(tx, id, body.acknowledgeOverlap, userId(ctx));
          await ctx.audit(tx, {
            action: "model.row_security",
            target: { type: "model", id, name: m.name },
            details: {
              changes: {
                ...changesOf({ enabled: before.enabled }, { enabled }),
                ...listChanges("openTables", before.openTables.slice().sort(), openTables),
              },
              ...overlapDetails(id, acked),
            },
          });
        });
        return rowSecurityOf(sql, id);
      }),
    },

    "/api/models/:id/row-rules/:groupId": {
      PUT: handler({ access: "admin", body: PutRowRuleRequestSchema }, async (ctx, body) => {
        const id = uuidParam(ctx.params, "id", "Model");
        const groupId = uuidParam(ctx.params, "groupId", "Group");
        const { sql } = ctx.deps;
        await sql.begin(async (tx) => {
          await lockRowSecurity(tx);
          const [m]: { name: string }[] = await tx`
            SELECT name::text AS name FROM models WHERE id = ${id} FOR UPDATE`;
          if (!m) throw errors.notFound("Model not found");
          const [g]: { name: string }[] = await tx`
            SELECT name::text AS name FROM groups WHERE id = ${groupId}`;
          if (!g) throw errors.notFound("Group not found");
          const def = await currentDefinition(tx, id);
          const attributes = await attributesById(tx);
          let conditions: RowRuleCondition[] = [];
          if ("conditions" in body) {
            const dims = new Map(def.dimensions.map((d) => [d.id, d]));
            conditions = body.conditions.map((c) => {
              // Only dimensions on the model's own tables, never query or report fields.
              const d = dims.get(c.dimension);
              if (!d)
                throw new HttpError(
                  400,
                  "bad_rule",
                  `"${c.dimension}" isn't a dimension of this model`,
                );
              const bound = { dimension: d.id, table: d.table, column: d.column, kind: d.kind };
              if ("attribute" in c) {
                const a = attributes.get(c.attribute.toLowerCase());
                if (!a) throw new HttpError(400, "bad_rule", "The user attribute doesn't exist");
                if (a.kind !== d.kind)
                  throw new HttpError(
                    400,
                    "bad_rule",
                    `The attribute "${a.name}" is a ${a.kind}, but "${d.label}" is a ${d.kind}`,
                  );
                return { ...bound, attribute: a.id };
              }
              const wrong = c.values.find((v) => !rowValueFits(d.kind, v));
              if (wrong !== undefined)
                throw new HttpError(
                  400,
                  "bad_rule",
                  `${JSON.stringify(wrong)} isn't a ${d.kind} value for "${d.label}"`,
                );
              return { ...bound, values: c.values };
            });
          }
          const was = await storedRule(tx, id, groupId);
          await tx`
            INSERT INTO model_row_rules (model_id, group_id, unrestricted, conditions, updated_by)
            VALUES (${id}, ${groupId}, ${"unrestricted" in body}, ${JSON.stringify(conditions)}::jsonb,
              ${userId(ctx)})
            ON CONFLICT (model_id, group_id) DO UPDATE SET unrestricted = EXCLUDED.unrestricted,
              conditions = EXCLUDED.conditions, updated_by = EXCLUDED.updated_by, updated_at = now()`;
          await bumpRevision(tx, id, userId(ctx));
          const names = attributeNames(attributes);
          await ctx.audit(tx, {
            action: "model.row_rule_save",
            target: { type: "model", id, name: m.name },
            details: {
              group: g.name,
              changes: {
                rule: {
                  from: ruleDetails(was, names),
                  to: ruleDetails({ unrestricted: "unrestricted" in body, conditions }, names),
                },
              },
            },
          });
        });
        return rowSecurityOf(sql, id);
      }),
      DELETE: handler({ access: "admin" }, async (ctx) => {
        const id = uuidParam(ctx.params, "id", "Model");
        const groupId = uuidParam(ctx.params, "groupId", "Group");
        const { sql } = ctx.deps;
        await sql.begin(async (tx) => {
          await lockRowSecurity(tx);
          const was = await storedRule(tx, id, groupId);
          const gone = await tx`
            DELETE FROM model_row_rules WHERE model_id = ${id} AND group_id = ${groupId} RETURNING 1`;
          if (!gone.length) return;
          await bumpRevision(tx, id, userId(ctx));
          const attributes = attributeNames(await attributesById(tx));
          const [names]: { model: string | null; grp: string | null }[] = await tx`SELECT
            (SELECT name::text FROM models WHERE id = ${id}) AS model,
            (SELECT name::text FROM groups WHERE id = ${groupId}) AS grp`;
          await ctx.audit(tx, {
            action: "model.row_rule_delete",
            target: { type: "model", id, name: names?.model },
            details: {
              group: names?.grp ?? null,
              changes: { rule: { from: ruleDetails(was, attributes), to: null } },
            },
          });
        });
        return rowSecurityOf(sql, id);
      }),
    },

    "/api/models/:id/row-security/preview": {
      GET: handler({ access: "admin" }, async (ctx): Promise<RowPreviewResponse> => {
        const id = uuidParam(ctx.params, "id", "Model");
        const who = new URL(ctx.req.url).searchParams.get("userId") ?? "";
        if (!UUID_RE.test(who)) throw errors.notFound("User not found");
        const { sql } = ctx.deps;
        const [u] = await sql`SELECT 1 FROM users WHERE id = ${who.toLowerCase()}`;
        if (!u) throw errors.notFound("User not found");
        const [m] = await sql`SELECT 1 FROM models WHERE id = ${id}`;
        if (!m) throw errors.notFound("Model not found");
        const access = await rowAccess(sql, who.toLowerCase(), id);
        const attributes = await attributesById(sql);
        return {
          userId: who.toLowerCase(),
          scope: access.scope,
          filter: access.filter,
          missingAttributes: access.missingAttributes.map((a) => ({
            id: a,
            name: attributes.get(a)?.name ?? a,
          })),
        };
      }),
    },
  };
}
