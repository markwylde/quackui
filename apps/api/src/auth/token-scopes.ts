import type { RouteHandler, RouteScope } from "../http.ts";

/**
 * Every endpoint an API token may call, and the scope it needs ("any": no scope; a list: any one
 * of them). An endpoint that isn't listed is for sessions only. Keep out anything that could mint
 * a credential outliving the token: tokens, passwords, single sign-on links, and creating or
 * changing users.
 */
export const TOKEN_ROUTES: Record<string, RouteScope> = {
  "GET /api/auth/me": "any",
  // The MCP endpoint is token-only; each tool needs the scope of the route it mirrors.
  "POST /api/mcp": "any",
  "GET /api/mcp": "any",
  "DELETE /api/mcp": "any",

  "GET /api/folders": "reports:read",
  "POST /api/folders": "reports:write",
  "GET /api/folders/:id": "reports:read",
  "PATCH /api/folders/:id": "reports:write",
  "DELETE /api/folders/:id": "reports:write",
  "GET /api/reports": "reports:read",
  "POST /api/reports": "reports:write",
  "GET /api/reports/:id": "reports:read",
  "PUT /api/reports/:id": "reports:write",
  "DELETE /api/reports/:id": "reports:write",
  "POST /api/reports/:id/duplicate": "reports:write",
  "POST /api/reports/:id/move": "reports:write",
  "GET /api/reports/:id/revisions": "reports:read",
  "GET /api/reports/:id/revisions/:revision": "reports:read",
  "POST /api/reports/:id/revisions/:revision/restore": "reports:write",
  "POST /api/reports/:id/images": "reports:write",
  "GET /api/reports/:id/images/:imageId": "reports:read",
  "PUT /api/reports/:id/tags": "reports:write",
  "PUT /api/reports/:id/favourite": "reports:write",
  "DELETE /api/reports/:id/favourite": "reports:write",

  "POST /api/models/:id/query": "data:read",
  "POST /api/models/:id/query/sql": "data:read",
  "POST /api/models/:id/query/batch": "data:read",
  "GET /api/ask": "reports:read",
  "POST /api/models/:id/ask": "reports:write",
  "POST /api/reports/:id/export": "data:read",

  "POST /api/reports/:id/runs": "runs:write",
  "GET /api/runs": "runs:read",
  "GET /api/runs/:id": "runs:read",
  "GET /api/runs/:id/results": "runs:read",
  "POST /api/runs/:id/cancel": "runs:write",
  "POST /api/runs/:id/export": "runs:read",
  "GET /api/runs/:id/deliveries": "runs:read",
  "POST /api/runs/:id/deliveries": "runs:write",
  "POST /api/deliveries/:id/retry": "runs:write",
  "GET /api/reports/:id/schedules": "runs:read",
  "POST /api/reports/:id/schedules": "runs:write",
  "POST /api/schedules/preview": "runs:read",
  "PUT /api/schedules/:id": "runs:write",
  "DELETE /api/schedules/:id": "runs:write",
  // Editors choose destinations when they schedule; settings also need admin:read (the handler).
  "GET /api/destinations": ["runs:read", "admin:read"],

  "GET /api/models": "models:read",
  "POST /api/models": "models:write",
  // Drafts and refreshes propose a definition; they save nothing.
  "POST /api/models/draft": "models:read",
  "POST /api/models/refresh": "models:read",
  "GET /api/models/:id": "models:read",
  "PUT /api/models/:id": "models:write",
  "DELETE /api/models/:id": "models:write",
  "GET /api/models/:id/versions": "models:read",
  "GET /api/models/:id/versions/:n": "models:read",
  "GET /api/sources": "models:read",
  "POST /api/sources/scan": "models:write",
  "POST /api/sources/upload": "models:write",
  "GET /api/sources/:id": "models:read",
  // Uploads need models:write, Postgres sources admin:write (checked in the handler).
  "DELETE /api/sources/:id": ["models:write", "admin:write"],
  "PUT /api/sources/:id/csv-settings": "models:write",
  // Postgres sources hold credentials: managing them is administration.
  "POST /api/sources/postgres": "admin:write",
  "POST /api/sources/postgres/test": "admin:write",
  "PUT /api/sources/:id/postgres": "admin:write",

  // Definitions as code: CI exports and previews with admin:read, imports with admin:write.
  "POST /api/definitions/export": "admin:read",
  "POST /api/definitions/import/preview": "admin:read",
  "POST /api/definitions/import": "admin:write",

  "GET /api/users": "admin:read",
  "GET /api/users/:id/attributes": "admin:read",
  "PUT /api/users/:id/attributes/:attributeId": "admin:write",
  "GET /api/attributes": "admin:read",
  "POST /api/attributes": "admin:write",
  "PATCH /api/attributes/:id": "admin:write",
  "DELETE /api/attributes/:id": "admin:write",
  "GET /api/groups": "admin:read",
  "POST /api/groups": "admin:write",
  "GET /api/groups/:id": "admin:read",
  "PATCH /api/groups/:id": "admin:write",
  "DELETE /api/groups/:id": "admin:write",
  "POST /api/groups/:id/members": "admin:write",
  "DELETE /api/groups/:id/members/:userId": "admin:write",
  "GET /api/folders/private": "admin:read",
  "GET /api/folders/:id/grants": "admin:read",
  "PUT /api/folders/:id/grants": "admin:write",
  "GET /api/models/:id/grants": "admin:read",
  "PUT /api/models/:id/grants": "admin:write",
  "GET /api/models/:id/row-security": "admin:read",
  "PUT /api/models/:id/row-security": "admin:write",
  "GET /api/models/:id/row-security/preview": "admin:read",
  "PUT /api/models/:id/row-rules/:groupId": "admin:write",
  "DELETE /api/models/:id/row-rules/:groupId": "admin:write",
  "GET /api/sources/:id/column-security": "admin:read",
  "PUT /api/sources/:id/column-security": "admin:write",
  "GET /api/sources/:id/column-security/preview": "admin:read",
  "POST /api/destinations": "admin:write",
  "PUT /api/destinations/:id": "admin:write",
  "DELETE /api/destinations/:id": "admin:write",
  "POST /api/destinations/:id/test": "admin:write",
};

/** Open the listed routes to tokens. A listed route that doesn't exist is a mistake. */
export function applyTokenScopes(routes: Record<string, Record<string, RouteHandler>>) {
  for (const [key, scope] of Object.entries(TOKEN_ROUTES)) {
    const [method = "", path = ""] = key.split(" ");
    const route = routes[path]?.[method];
    if (!route) throw new Error(`No such route for API tokens: ${key}`);
    route.tokenScope = scope;
  }
}
