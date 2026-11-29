/** Admin routes for column-level security on a source (add-column-level-security). */
import { PutColumnSecurityRequestSchema } from "@quackui/shared";
import { errors, type Handler } from "../http.ts";
import { UUID_RE } from "../sources/repo.ts";
import { columnSecurityOf, previewColumns, putColumnSecurity } from "./columns.ts";

function sourceId(params: Record<string, string>): string {
  const id = params.id ?? "";
  if (!UUID_RE.test(id)) throw errors.notFound("Source not found");
  return id.toLowerCase();
}

export function columnSecurityRoutes(handler: Handler) {
  return {
    "/api/sources/:id/column-security": {
      GET: handler({ access: "admin" }, async (ctx) =>
        columnSecurityOf(ctx.deps.sql, sourceId(ctx.params)),
      ),
      PUT: handler({ access: "admin", body: PutColumnSecurityRequestSchema }, async (ctx, body) => {
        const id = sourceId(ctx.params);
        await putColumnSecurity(ctx.deps.sql, id, body, ctx.user?.id ?? null, ctx.audit);
        return columnSecurityOf(ctx.deps.sql, id);
      }),
    },

    "/api/sources/:id/column-security/preview": {
      GET: handler({ access: "admin" }, async (ctx) => {
        const id = sourceId(ctx.params);
        const who = new URL(ctx.req.url).searchParams.get("userId") ?? "";
        if (!UUID_RE.test(who)) throw errors.notFound("User not found");
        return previewColumns(ctx.deps.sql, id, who.toLowerCase());
      }),
    },
  };
}
