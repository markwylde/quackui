import { CreateTokenRequestSchema } from "@quackui/shared";
import { errors, type Handler, json } from "../http.ts";
import { createToken, listTokens, revokeToken } from "./tokens.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function idParam(params: Record<string, string>, name: string, what: string): string {
  const id = params[name] ?? "";
  if (!UUID_RE.test(id)) throw errors.notFound(`${what} not found`);
  return id;
}

/** Token management. None is in the scope table: a token can't manage tokens. */
export function tokenRoutes(handler: Handler) {
  return {
    "/api/tokens": {
      GET: handler({ access: "viewer" }, async (ctx) => {
        if (!ctx.user) throw errors.unauthorized();
        return { tokens: await listTokens(ctx.deps.sql, ctx.user.id) };
      }),
      POST: handler({ access: "viewer", body: CreateTokenRequestSchema }, async (ctx, body) => {
        if (!ctx.user) throw errors.unauthorized();
        return json(await createToken(ctx.deps.sql, ctx.user, body, ctx.audit), { status: 201 });
      }),
    },

    "/api/tokens/:id": {
      DELETE: handler({ access: "viewer" }, async (ctx) => {
        if (!ctx.user) throw errors.unauthorized();
        const id = idParam(ctx.params, "id", "Token");
        if (!(await revokeToken(ctx.deps.sql, ctx.user.id, id, ctx.audit)))
          throw errors.notFound("Token not found");
      }),
    },

    "/api/users/:id/tokens": {
      GET: handler({ access: "admin" }, async (ctx) => {
        const id = idParam(ctx.params, "id", "User");
        const [user] = await ctx.deps.sql`SELECT 1 FROM users WHERE id = ${id}`;
        if (!user) throw errors.notFound("User not found");
        return { tokens: await listTokens(ctx.deps.sql, id) };
      }),
    },

    "/api/users/:id/tokens/:tokenId": {
      DELETE: handler({ access: "admin" }, async (ctx) => {
        const id = idParam(ctx.params, "id", "User");
        const tokenId = idParam(ctx.params, "tokenId", "Token");
        if (!(await revokeToken(ctx.deps.sql, id, tokenId, ctx.audit)))
          throw errors.notFound("Token not found");
      }),
    },
  };
}
