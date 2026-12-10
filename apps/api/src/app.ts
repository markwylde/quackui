import { attributeRoutes } from "./access/attributeroutes.ts";
import { columnSecurityRoutes } from "./access/columnroutes.ts";
import { accessRoutes } from "./access/routes.ts";
import { rowSecurityRoutes } from "./access/rowroutes.ts";
import { aggregateRoutes } from "./aggregates/routes.ts";
import { createProvider } from "./ask/provider.ts";
import { askRoutes } from "./ask/routes.ts";
import { AskService } from "./ask/service.ts";
import { auditRoutes } from "./audit/routes.ts";
import { OidcService } from "./auth/oidc.ts";
import { authRoutes } from "./auth/routes.ts";
import { sessionResolver } from "./auth/session.ts";
import { ssoRoutes } from "./auth/sso-routes.ts";
import { tokenRoutes } from "./auth/token-routes.ts";
import { applyTokenScopes } from "./auth/token-scopes.ts";
import { tokenResolver } from "./auth/tokens.ts";
import { definitionRoutes } from "./definitions/routes.ts";
import { deliveryRoutes } from "./delivery/routes.ts";
import { embedRoutes } from "./embed/routes.ts";
import { exportRoutes } from "./export/routes.ts";
import { healthRoutes } from "./health.ts";
import { type AppDeps, errorResponse, errors, makeHandler, type RouteHandler } from "./http.ts";
import type { RouteTable } from "./mcp/dispatch.ts";
import { mcpRoutes } from "./mcp/routes.ts";
import { HTTP_METHODS, httpDuration, httpInFlight, httpRequests } from "./metrics.ts";
import { metricsRoutes } from "./metrics-routes.ts";
import { modelRoutes } from "./models/routes.ts";
import { queryMonitorRoutes } from "./query/monitor-routes.ts";
import { queryRoutes } from "./query/routes.ts";
import { imageRoutes } from "./reports/images.ts";
import { revisionRoutes } from "./reports/revisions.ts";
import { reportRoutes } from "./reports/routes.ts";
import { runRoutes } from "./runs/routes.ts";
import { shareRoutes } from "./share/routes.ts";
import { postgresSourceRoutes } from "./sources/postgres-routes.ts";
import { sourceRoutes } from "./sources/routes.ts";
import { usageRoutes } from "./usage/routes.ts";
import { userRoutes } from "./users/routes.ts";

export function createRoutes(input: AppDeps) {
  const oidcSettings = input.config?.oidc;
  const deps: AppDeps = {
    ...input,
    oidc: input.oidc ?? (oidcSettings ? new OidcService(oidcSettings) : null),
    ask:
      input.ask ??
      new AskService(input.sql, createProvider(input.config?.ai ?? null), input.queries),
  };
  const handler = makeHandler(deps, sessionResolver, tokenResolver);
  // The routes as built, before metrics wrap them: MCP tools call these, counted once as /api/mcp.
  let plain: RouteTable = {};
  const routes = {
    ...healthRoutes(handler),
    ...authRoutes(handler),
    ...ssoRoutes(handler),
    ...tokenRoutes(handler),
    ...userRoutes(handler),
    ...sourceRoutes(handler),
    ...postgresSourceRoutes(handler),
    ...modelRoutes(handler),
    ...aggregateRoutes(handler),
    ...queryRoutes(handler),
    ...askRoutes(handler, deps.ask as AskService),
    ...reportRoutes(handler),
    ...imageRoutes(handler),
    ...revisionRoutes(handler),
    ...accessRoutes(handler),
    ...rowSecurityRoutes(handler),
    ...columnSecurityRoutes(handler),
    ...attributeRoutes(handler),
    ...runRoutes(handler),
    ...exportRoutes(handler),
    ...deliveryRoutes(handler),
    ...shareRoutes(handler),
    ...embedRoutes(handler),
    ...auditRoutes(handler),
    ...usageRoutes(handler),
    ...queryMonitorRoutes(handler),
    ...definitionRoutes(handler),
    ...mcpRoutes(handler, () => plain),
  };
  applyTokenScopes(routes);
  plain = Object.fromEntries(Object.entries(routes).map(([path, m]) => [path, { ...m }]));
  instrumentRoutes(routes);
  return {
    ...routes,
    // Outside /api, so the web service never forwards it; scrapes are not counted as requests.
    ...metricsRoutes(handler),
  };
}

const methodLabel = (method: string) => (HTTP_METHODS.has(method) ? method : "other");

/**
 * Counts every request under its route pattern (design D2), never the raw path. Runs after
 * applyTokenScopes and copies `access`/`tokenScope` so token checks see the same route.
 */
function instrumentRoutes(routes: Record<string, Record<string, RouteHandler>>) {
  for (const [route, methods] of Object.entries(routes)) {
    for (const [method, inner] of Object.entries(methods)) {
      const wrapped: RouteHandler = async (req, server) => {
        const started = performance.now();
        httpInFlight.inc({});
        let status = 500;
        try {
          const res = await inner(req, server);
          status = res.status;
          return res;
        } finally {
          httpInFlight.dec({});
          const labels = { method: methodLabel(method), route };
          httpRequests.inc({ ...labels, status: String(status) });
          httpDuration.observe(labels, (performance.now() - started) / 1000);
        }
      };
      methods[method] = Object.assign(wrapped, {
        access: inner.access,
        tokenScope: inner.tokenScope,
      });
    }
  }
}

/** The answer for paths no route serves, counted under one `unmatched` label. */
export function notFound(req?: Request): Response {
  const res = errorResponse(errors.notFound());
  httpRequests.inc({
    method: methodLabel(req?.method ?? "GET"),
    route: "unmatched",
    status: String(res.status),
  });
  return res;
}
