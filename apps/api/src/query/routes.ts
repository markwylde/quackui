import {
  MAX_QUERY_BATCH_REQUEST_BYTES,
  QueryBatchRequestSchema,
  RunQueryRequestSchema,
} from "@quackui/shared";
import { type Actor, requireReport } from "../access/index.ts";
import { type Ctx, errors, type Handler, HttpError, jsonText } from "../http.ts";
import { UUID_RE } from "../sources/repo.ts";
import type { QueryContext } from "./service.ts";

function modelId(ctx: Ctx): string {
  const id = ctx.params.id ?? "";
  if (!UUID_RE.test(id)) throw new HttpError(404, "not_found", "Model not found");
  return id.toLowerCase();
}

/**
 * Where a query comes from, and the report it is for once that is checked: it must exist, use
 * this model and be viewable, else 404 before anything runs (admin-slow-queries D5).
 */
async function contextOf(ctx: Ctx, modelId: string, reportId?: string): Promise<QueryContext> {
  const origin = ctx.apiToken ? "api" : "app";
  if (!reportId) return { origin };
  const id = reportId.toLowerCase();
  const report = await requireReport(ctx.deps.sql, ctx.user as Actor, id, "view");
  if (report.model_id !== modelId) throw errors.notFound("Report not found");
  return { origin, reportId: id };
}

/** Busy answers carry Retry-After so clients back off. */
async function withRetryAfter<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HttpError && err.code === "busy") ctx.headers.set("retry-after", "5");
    throw err;
  }
}

export function queryRoutes(handler: Handler) {
  return {
    "/api/models/:id/query": {
      POST: handler({ access: "viewer", body: RunQueryRequestSchema }, (ctx, body) =>
        withRetryAfter(ctx, async () => {
          const id = modelId(ctx);
          const context = await contextOf(ctx, id, body.reportId);
          const result = await ctx.deps.queries.run(ctx.user as Actor, id, body.spec, {
            cache: body.cache,
            signal: ctx.req.signal,
            context,
          });
          ctx.deps.runs.usage.queries(id);
          return result;
        }),
      ),
    },
    "/api/models/:id/query/sql": {
      POST: handler({ access: "viewer", body: RunQueryRequestSchema }, (ctx, body) =>
        ctx.deps.queries.preview(ctx.user as Actor, modelId(ctx), body.spec),
      ),
    },
    "/api/models/:id/query/batch": {
      POST: handler(
        {
          access: "viewer",
          body: QueryBatchRequestSchema,
          maxBodyBytes: MAX_QUERY_BATCH_REQUEST_BYTES,
          idleTimeout: 0,
        },
        (ctx, body) =>
          withRetryAfter(ctx, async () => {
            const id = modelId(ctx);
            const context = await contextOf(ctx, id, body.reportId);
            const { text, results } = await ctx.deps.queries.runBatchCounted(
              ctx.user as Actor,
              id,
              body,
              ctx.req.signal,
              undefined,
              context,
            );
            ctx.deps.runs.usage.queries(id, results);
            return jsonText(text);
          }),
      ),
    },
  };
}
