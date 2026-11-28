/** Admin routes for row-level security on a model (add-row-level-security). */
import {
  type FilterValue,
  type ModelDefinition,
  PutRowRuleRequestSchema,
  PutRowSecurityRequestSchema,
  type RowCondition,
  type RowPreviewResponse,
  type RowSecurityResponse,
  refKey,
} from "@quackui/shared";
import type { SQL } from "bun";
import { type Ctx, errors, type Handler, HttpError } from "../http.ts";
import { UUID_RE } from "../sources/repo.ts";
import { modelSnapshot, rowAccess, rowSettings } from "./rows.ts";
import {
  bumpRevision,
  guardOverlaps,
  lockRowSecurity,
  overlapsOf,
  ruleDto,
  rulesOf,
  rowWarnings,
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

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const fits = (kind: RowCondition["kind"], v: FilterValue) => {
  switch (kind) {
    case "number":
      return typeof v === "number" && Number.isFinite(v);
    case "boolean":
      return typeof v === "boolean";
    case "date":
      return (
        typeof v === "string" &&
        DATE_RE.test(v) &&
        new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v
      );
    case "text":
      return typeof v === "string";
  }
};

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
          const [m] = await tx`SELECT 1 FROM models WHERE id = ${id} FOR UPDATE`;
          if (!m) throw errors.notFound("Model not found");
          const def = await currentDefinition(tx, id);
          const before = await rowSettings(tx, id);
          const openTables = [...new Set(body.openTables ?? before.openTables)].sort();
          const roles = new Map(def.tables.map((t) => [refKey(t.ref), t.role]));
          const bad = openTables.filter((k) => roles.get(k) !== "dimension");
          if (bad.length)
            throw new HttpError(
              400,
              "bad_open_table",
              "Only dimension tables of the model can be open reference data",
              { tables: bad },
            );
          const changed =
            before.enabled !== body.enabled ||
            JSON.stringify(before.openTables.slice().sort()) !== JSON.stringify(openTables);
          if (!changed) return;
          await bumpRevision(tx, id, userId(ctx));
          await tx`UPDATE model_row_security SET enabled = ${body.enabled},
            open_tables = ${JSON.stringify(openTables)}::jsonb WHERE model_id = ${id}`;
          if (body.enabled) await guardOverlaps(tx, id, body.acknowledgeOverlap, userId(ctx));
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
          const [m] = await tx`SELECT 1 FROM models WHERE id = ${id} FOR UPDATE`;
          if (!m) throw errors.notFound("Model not found");
          const [g] = await tx`SELECT 1 FROM groups WHERE id = ${groupId}`;
          if (!g) throw errors.notFound("Group not found");
          const def = await currentDefinition(tx, id);
          let conditions: RowCondition[] = [];
          if ("conditions" in body) {
            const dims = new Map(def.dimensions.map((d) => [d.id, d]));
            conditions = body.conditions.map((c) => {
              // Only dimensions on the model's own tables, never query or report fields.
              const d = dims.get(c.dimension);
              if (!d)
                throw new HttpError(400, "bad_rule", `"${c.dimension}" isn't a dimension of this model`);
              const wrong = c.values.find((v) => !fits(d.kind, v));
              if (wrong !== undefined)
                throw new HttpError(
                  400,
                  "bad_rule",
                  `${JSON.stringify(wrong)} isn't a ${d.kind} value for "${d.label}"`,
                );
              return {
                dimension: d.id,
                table: d.table,
                column: d.column,
                kind: d.kind,
                values: c.values,
              };
            });
          }
          await tx`
            INSERT INTO model_row_rules (model_id, group_id, unrestricted, conditions, updated_by)
            VALUES (${id}, ${groupId}, ${"unrestricted" in body}, ${JSON.stringify(conditions)}::jsonb,
              ${userId(ctx)})
            ON CONFLICT (model_id, group_id) DO UPDATE SET unrestricted = EXCLUDED.unrestricted,
              conditions = EXCLUDED.conditions, updated_by = EXCLUDED.updated_by, updated_at = now()`;
          await bumpRevision(tx, id, userId(ctx));
        });
        return rowSecurityOf(sql, id);
      }),
      DELETE: handler({ access: "admin" }, async (ctx) => {
        const id = uuidParam(ctx.params, "id", "Model");
        const groupId = uuidParam(ctx.params, "groupId", "Group");
        const { sql } = ctx.deps;
        await sql.begin(async (tx) => {
          await lockRowSecurity(tx);
          const gone = await tx`
            DELETE FROM model_row_rules WHERE model_id = ${id} AND group_id = ${groupId} RETURNING 1`;
          if (gone.length) await bumpRevision(tx, id, userId(ctx));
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
        return { userId: who.toLowerCase(), scope: access.scope, filter: access.filter };
      }),
    },
  };
}

