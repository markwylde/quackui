/** Admin-only aggregate routes (pre-aggregated-tables D11). Sessions only: no token scope. */

import { validateAggregate } from "@quackui/query";
import {
  AGGREGATE_LIMITS,
  type Aggregate,
  type AggregateDefinition,
  CreateAggregateRequestSchema,
  refKey,
  UpdateAggregateRequestSchema,
} from "@quackui/shared";
import type { SQL } from "bun";
import { changesOf, listChanges } from "../audit/record.ts";
import { type Ctx, errors, type Handler, HttpError, json } from "../http.ts";
import { parseJson, UUID_RE } from "../sources/repo.ts";
import type { AggregateRow, AggregatesService, ModelView } from "./service.ts";
import { signatureOf } from "./service.ts";

const idOf = (params: Record<string, string>, key: string, what: string) => {
  const id = params[key] ?? "";
  if (!UUID_RE.test(id)) throw errors.notFound(`${what} not found`);
  return id.toLowerCase();
};

const modelOf = (ctx: Ctx) => idOf(ctx.params, "id", "Model");
const aggregateOf = (ctx: Ctx) => idOf(ctx.params, "aid", "Aggregate");

const isUniqueViolation = (err: unknown) => {
  const e = err as { errno?: string; code?: string };
  return e?.errno === "23505" || e?.code === "23505";
};

const labelTaken = () =>
  new HttpError(409, "aggregate_label_taken", "Another aggregate of this model has that label");

/** The model's name, for audit entries. */
async function modelName(tx: SQL, modelId: string): Promise<string | null> {
  const [m]: { name: string }[] =
    await tx`SELECT name::text AS name FROM models WHERE id = ${modelId}`;
  return m?.name ?? null;
}

const definitionOf = (row: AggregateRow) =>
  parseJson<AggregateDefinition>(row.definition) as AggregateDefinition;

async function viewOf(service: AggregatesService, modelId: string): Promise<ModelView> {
  const view = await service.view(modelId);
  if (!view) throw errors.notFound("Model not found");
  return view;
}

function check(view: ModelView, def: AggregateDefinition) {
  const problems = validateAggregate(view.def, view.kinds, def);
  if (problems.length)
    throw new HttpError(400, "invalid_aggregate", problems[0]?.message ?? "Invalid aggregate", {
      problems,
    });
}

async function rowOf(sql: SQL, modelId: string, id: string): Promise<AggregateRow> {
  const [row]: AggregateRow[] = await sql`
    SELECT * FROM model_aggregates WHERE id = ${id} AND model_id = ${modelId}`;
  if (!row) throw errors.notFound("Aggregate not found");
  return row;
}

async function one(service: AggregatesService, sql: SQL, modelId: string, id: string) {
  const view = await viewOf(service, modelId);
  const [a] = await service.describe(view, [await rowOf(sql, modelId, id)]);
  return a as Aggregate;
}

/** Build requests from admin edits wait for nothing: a failure here mustn't fail the edit. */
const request = (service: AggregatesService, id: string) =>
  service.requestBuild(id, { force: true }).catch(() => null);

export function aggregateRoutes(handler: Handler) {
  return {
    "/api/models/:id/aggregates": {
      GET: handler({ access: "admin" }, async (ctx) => {
        const list = await ctx.deps.queries.aggregates.list(modelOf(ctx));
        if (!list) throw errors.notFound("Model not found");
        return { aggregates: list };
      }),
      POST: handler({ access: "admin", body: CreateAggregateRequestSchema }, async (ctx, body) => {
        const { sql, queries } = ctx.deps;
        const service = queries.aggregates;
        const modelId = modelOf(ctx);
        const view = await viewOf(service, modelId);
        const def: AggregateDefinition = {
          table: body.table,
          grain: body.grain,
          measures: body.measures,
        };
        check(view, def);
        let id: string;
        try {
          id = await sql.begin(async (tx) => {
            // Locked, so concurrent creates can't pass the limit together.
            const [m]: { id: string; name: string }[] =
              await tx`SELECT id, name::text AS name FROM models WHERE id = ${modelId} FOR UPDATE`;
            if (!m) throw errors.notFound("Model not found");
            const [{ n } = { n: 0 }]: { n: number }[] = await tx`
                SELECT count(*)::int AS n FROM model_aggregates WHERE model_id = ${modelId}`;
            if (n >= AGGREGATE_LIMITS.perModel)
              throw new HttpError(
                409,
                "too_many_aggregates",
                `A model can have at most ${AGGREGATE_LIMITS.perModel} aggregates`,
              );
            const [row]: { id: string }[] = await tx`
                INSERT INTO model_aggregates (model_id, label, definition, enabled, auto_refresh,
                  created_by, updated_by)
                VALUES (${modelId}, ${body.label}, ${JSON.stringify(def)}::jsonb, ${body.enabled},
                  ${body.autoRefresh}, ${ctx.user?.id ?? null}, ${ctx.user?.id ?? null})
                RETURNING id`;
            const aid = (row as { id: string }).id;
            await ctx.audit(tx, {
              action: "aggregate.create",
              target: { type: "aggregate", id: aid, name: body.label },
              details: { model: m.name, modelId },
            });
            return aid;
          });
        } catch (err) {
          if (isUniqueViolation(err)) throw labelTaken();
          throw err;
        }
        if (body.enabled) await request(service, id);
        return json(await one(service, sql, modelId, id), { status: 201 });
      }),
    },

    "/api/models/:id/aggregates/:aid": {
      GET: handler({ access: "admin" }, async (ctx) =>
        one(ctx.deps.queries.aggregates, ctx.deps.sql, modelOf(ctx), aggregateOf(ctx)),
      ),
      PUT: handler({ access: "admin", body: UpdateAggregateRequestSchema }, async (ctx, body) => {
        const { sql, queries } = ctx.deps;
        const service = queries.aggregates;
        const modelId = modelOf(ctx);
        const id = aggregateOf(ctx);
        const view = await viewOf(service, modelId);
        let rebuild = false;
        try {
          await sql.begin(async (tx) => {
            const [row]: AggregateRow[] = await tx`
                SELECT * FROM model_aggregates WHERE id = ${id} AND model_id = ${modelId}
                FOR UPDATE`;
            if (!row) throw errors.notFound("Aggregate not found");
            const before = definitionOf(row);
            const def: AggregateDefinition = {
              table: body.table ?? before.table,
              grain: body.grain ?? before.grain,
              measures: body.measures ?? before.measures,
            };
            const enabled = body.enabled ?? row.enabled;
            const autoRefresh = body.autoRefresh ?? row.auto_refresh;
            const label = body.label ?? row.label;
            const changed = changesOf(
              {
                label: row.label,
                ...before,
                enabled: row.enabled,
                autoRefresh: row.auto_refresh,
              } as Record<string, unknown>,
              { label, ...def, enabled, autoRefresh },
            );
            if (!changed) return;
            const reshaped = changed.table || changed.grain || changed.measures;
            if (reshaped) check(view, def);
            await tx`
                UPDATE model_aggregates SET label = ${label}, definition = ${JSON.stringify(def)}::jsonb,
                  enabled = ${enabled}, auto_refresh = ${autoRefresh},
                  updated_by = ${ctx.user?.id ?? null}, updated_at = now()
                WHERE id = ${id}`;
            await ctx.audit(tx, {
              action: "aggregate.update",
              target: { type: "aggregate", id, name: label },
              details: {
                model: await modelName(tx, modelId),
                modelId,
                // What changed; lists by what left and came, never the whole definition.
                changes: {
                  ...(changed.label && { label: changed.label }),
                  ...(changed.table && {
                    table: { from: refKey(before.table), to: refKey(def.table) },
                  }),
                  ...listChanges("grain", before.grain, def.grain),
                  ...listChanges("measures", before.measures, def.measures),
                  ...(changed.enabled && { enabled: changed.enabled }),
                  ...(changed.autoRefresh && { autoRefresh: changed.autoRefresh }),
                },
              },
            });
            // A new shape needs a build; so does re-enabling one with no fresh build.
            const reenabled = changed.enabled && enabled && autoRefresh;
            rebuild = enabled && (!!reshaped || !!reenabled);
          });
        } catch (err) {
          if (isUniqueViolation(err)) throw labelTaken();
          throw err;
        }
        const result = await one(service, sql, modelId, id);
        if (rebuild && result.status !== "ready" && result.status !== "invalid") {
          await request(service, id);
          return one(service, sql, modelId, id);
        }
        return result;
      }),
      DELETE: handler({ access: "admin" }, async (ctx) => {
        const modelId = modelOf(ctx);
        const id = aggregateOf(ctx);
        await ctx.deps.sql.begin(async (tx) => {
          const [row]: AggregateRow[] = await tx`
            SELECT * FROM model_aggregates WHERE id = ${id} AND model_id = ${modelId} FOR UPDATE`;
          if (!row) throw errors.notFound("Aggregate not found");
          // The trigger moves its folder to the trash, removed after the grace period.
          await tx`DELETE FROM model_aggregates WHERE id = ${id}`;
          await ctx.audit(tx, {
            action: "aggregate.delete",
            target: { type: "aggregate", id, name: row.label },
            details: { model: await modelName(tx, modelId), modelId },
          });
        });
      }),
    },

    "/api/models/:id/aggregates/:aid/refresh": {
      POST: handler({ access: "admin" }, async (ctx) => {
        const { sql, queries } = ctx.deps;
        const service = queries.aggregates;
        const modelId = modelOf(ctx);
        const id = aggregateOf(ctx);
        const view = await viewOf(service, modelId);
        const row = await rowOf(sql, modelId, id);
        if (!row.enabled)
          throw new HttpError(409, "aggregate_disabled", "Enable the aggregate to refresh it");
        check(view, definitionOf(row));
        await service.requestBuild(id, {
          force: true,
          signature: signatureOf(view.def, definitionOf(row)),
        });
        await sql.begin(async (tx) =>
          ctx.audit(tx, {
            action: "aggregate.refresh",
            target: { type: "aggregate", id, name: row.label },
            details: { model: await modelName(tx, modelId), modelId },
          }),
        );
        return json(await one(service, sql, modelId, id), { status: 202 });
      }),
    },
  };
}
