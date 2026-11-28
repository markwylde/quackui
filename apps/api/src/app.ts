import { rowSecurityRoutes } from "./access/rowroutes.ts";
import { accessRoutes } from "./access/routes.ts";
import { authRoutes } from "./auth/routes.ts";
import { sessionResolver } from "./auth/session.ts";
import { healthRoutes } from "./health.ts";
import { type AppDeps, errorResponse, errors, makeHandler } from "./http.ts";
import { modelRoutes } from "./models/routes.ts";
import { queryRoutes } from "./query/routes.ts";
import { reportRoutes } from "./reports/routes.ts";
import { runRoutes } from "./runs/routes.ts";
import { sourceRoutes } from "./sources/routes.ts";
import { userRoutes } from "./users/routes.ts";

export function createRoutes(deps: AppDeps) {
  const handler = makeHandler(deps, sessionResolver);
  return {
    ...healthRoutes(handler),
    ...authRoutes(handler),
    ...userRoutes(handler),
    ...sourceRoutes(handler),
    ...modelRoutes(handler),
    ...queryRoutes(handler),
    ...reportRoutes(handler),
    ...accessRoutes(handler),
    ...rowSecurityRoutes(handler),
    ...runRoutes(handler),
  };
}

export function notFound(): Response {
  return errorResponse(errors.notFound());
}
