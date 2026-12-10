import { MCP_MAX_BODY_BYTES, MCP_PROTOCOL_VERSIONS } from "@quackui/shared";
import { errors, type Handler, json, readBodyText } from "../http.ts";
import { makeDispatch, type RouteTable } from "./dispatch.ts";
import { handleMessage } from "./protocol.ts";

const notAllowed = () =>
  new Response(null, { status: 405, headers: { allow: "POST", "cache-control": "no-store" } });

/**
 * The MCP endpoint (mcp-server): stateless Streamable HTTP, API tokens only. Tools call the REST
 * routes in `routes()`, which must be the table without metrics wrappers.
 */
export function mcpRoutes(handler: Handler, routes: () => RouteTable) {
  const dispatch = makeDispatch(routes);
  return {
    "/api/mcp": {
      POST: handler({ access: "viewer", tokenOnly: true, idleTimeout: 0 }, async (ctx) => {
        const version = ctx.req.headers.get("mcp-protocol-version");
        if (version !== null && !(MCP_PROTOCOL_VERSIONS as readonly string[]).includes(version))
          throw errors.badRequest(`Unsupported MCP protocol version: ${version}`);
        const raw = await readBodyText(ctx.req, MCP_MAX_BODY_BYTES);
        const reply = await handleMessage(ctx, dispatch, raw);
        if (reply.body === null)
          return new Response(null, { status: 202, headers: { "cache-control": "no-store" } });
        return json(reply.body, { status: reply.status });
      }),
      // No server-sent stream and no sessions to end.
      GET: handler({ access: "viewer", tokenOnly: true }, async () => notAllowed()),
      DELETE: handler({ access: "viewer", tokenOnly: true }, async () => notAllowed()),
    },
  };
}
