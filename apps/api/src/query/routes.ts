import {
  MAX_QUERY_BATCH_REQUEST_BYTES,
  QueryBatchRequestSchema,
  RunQueryRequestSchema,
} from "@quackui/shared";
import type { Actor } from "../access/index.ts";
import { type Ctx, type Handler, HttpError, jsonText } from "../http.ts";
import { UUID_RE } from "../sources/repo.ts";

function modelId(ctx: Ctx): string {
  const id = ctx.params.id ?? "";
  if (!UUID_RE.test(id)) throw new HttpError(404, "not_found", "Model not found");
  return id.toLowerCase();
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
          const result = await ctx.deps.queries.run(ctx.user as Actor, id, body.spec, {
            cache: body.cache,
            signal: ctx.req.signal,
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
            const { text, results } = await ctx.deps.queries.runBatchCounted(
              ctx.user as Actor,
              id,
              body,
              ctx.req.signal,
            );
            ctx.deps.runs.usage.queries(id, results);
            return jsonText(text);
          }),
      ),
    },
  };
}
