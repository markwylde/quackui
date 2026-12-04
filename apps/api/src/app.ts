import { attributeRoutes } from "./access/attributeroutes.ts";
import { columnSecurityRoutes } from "./access/columnroutes.ts";
import { accessRoutes } from "./access/routes.ts";
import { rowSecurityRoutes } from "./access/rowroutes.ts";
import { auditRoutes } from "./audit/routes.ts";
import { OidcService } from "./auth/oidc.ts";
import { authRoutes } from "./auth/routes.ts";
import { sessionResolver } from "./auth/session.ts";
import { ssoRoutes } from "./auth/sso-routes.ts";
import { tokenRoutes } from "./auth/token-routes.ts";
import { applyTokenScopes } from "./auth/token-scopes.ts";
import { tokenResolver } from "./auth/tokens.ts";
import { deliveryRoutes } from "./delivery/routes.ts";
import { embedRoutes } from "./embed/routes.ts";
import { exportRoutes } from "./export/routes.ts";
import { healthRoutes } from "./health.ts";
import { type AppDeps, errorResponse, errors, makeHandler } from "./http.ts";
import { modelRoutes } from "./models/routes.ts";
import { queryRoutes } from "./query/routes.ts";
import { imageRoutes } from "./reports/images.ts";
import { revisionRoutes } from "./reports/revisions.ts";
import { reportRoutes } from "./reports/routes.ts";
import { runRoutes } from "./runs/routes.ts";
import { shareRoutes } from "./share/routes.ts";
import { sourceRoutes } from "./sources/routes.ts";
import { userRoutes } from "./users/routes.ts";

export function createRoutes(input: AppDeps) {
  const oidcSettings = input.config?.oidc;
  const deps: AppDeps = {
    ...input,
    oidc: input.oidc ?? (oidcSettings ? new OidcService(oidcSettings) : null),
  };
  const handler = makeHandler(deps, sessionResolver, tokenResolver);
  const routes = {
    ...healthRoutes(handler),
    ...authRoutes(handler),
    ...ssoRoutes(handler),
    ...tokenRoutes(handler),
    ...userRoutes(handler),
    ...sourceRoutes(handler),
    ...modelRoutes(handler),
    ...queryRoutes(handler),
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
  };
  applyTokenScopes(routes);
  return routes;
}

export function notFound(): Response {
  return errorResponse(errors.notFound());
}
