/** Definitions export, preview and import (models-reports-as-code D9). Admins only. */
import {
  ApplyImportRequestSchema,
  DEFINITIONS_FILE_NAME,
  ExportDefinitionsRequestSchema,
  MAX_IMPORT_REQUEST_BYTES,
  PreviewImportRequestSchema,
} from "@quackui/shared";
import type { Handler } from "../http.ts";
import { exportDefinitions } from "./export.ts";
import { runImport } from "./import.ts";

/** Long enough for a large bundle; Bun's default would drop it after 10 seconds. */
const IDLE_TIMEOUT = 255;

export function definitionRoutes(handler: Handler) {
  return {
    "/api/definitions/export": {
      POST: handler(
        { access: "admin", body: ExportDefinitionsRequestSchema, idleTimeout: IDLE_TIMEOUT },
        async (ctx, body) => {
          const { sql } = ctx.deps;
          const out = await sql.begin(async (tx) => {
            // One snapshot for every read, so a report moved meanwhile is neither lost nor misplaced.
            await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`;
            const exported = await exportDefinitions(tx, body);
            // Recorded before the file is returned (audit-log: Recorded definitions export).
            await ctx.audit(tx, {
              action: "definitions.export",
              details: { models: exported.models, reports: exported.reports },
            });
            return exported;
          });
          return new Response(out.text, {
            headers: {
              "content-type": "application/json; charset=utf-8",
              "content-disposition": `attachment; filename="${DEFINITIONS_FILE_NAME}"`,
              "cache-control": "no-store",
              "x-content-type-options": "nosniff",
            },
          });
        },
      ),
    },

    "/api/definitions/import/preview": {
      POST: handler(
        {
          access: "admin",
          body: PreviewImportRequestSchema,
          maxBodyBytes: MAX_IMPORT_REQUEST_BYTES,
          idleTimeout: IDLE_TIMEOUT,
        },
        async (ctx, body) => (await runImport(ctx, body, "preview")).plan,
      ),
    },

    "/api/definitions/import": {
      POST: handler(
        {
          access: "admin",
          body: ApplyImportRequestSchema,
          maxBodyBytes: MAX_IMPORT_REQUEST_BYTES,
          idleTimeout: IDLE_TIMEOUT,
        },
        async (ctx, body) => (await runImport(ctx, body, "apply")).result,
      ),
    },
  };
}
