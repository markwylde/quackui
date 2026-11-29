import { contentDisposition } from "@quackui/export";
import {
  EXPORT_NOTICES_HEADER,
  encodeExportNotices,
  MAX_EXPORT_REQUEST_BYTES,
  ReportExportRequestSchema,
  RunExportRequestSchema,
} from "@quackui/shared";
import type { Actor } from "../access/index.ts";
import type { AuditInput } from "../audit/record.ts";
import { type Ctx, errors, type Handler, HttpError } from "../http.ts";
import { UUID_RE } from "../sources/repo.ts";
import type { ExportFile } from "./service.ts";

function idParam(ctx: Ctx, what: string): string {
  const id = ctx.params.id ?? "";
  if (!UUID_RE.test(id)) throw errors.notFound(`${what} not found`);
  return id.toLowerCase();
}

function fileResponse(file: ExportFile): Response {
  const headers = new Headers({
    "content-type": file.mediaType,
    "content-disposition": contentDisposition(file.fileName),
    "content-length": String(file.bytes.byteLength),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  if (file.notices.length) headers.set(EXPORT_NOTICES_HEADER, encodeExportNotices(file.notices));
  return new Response(file.bytes, { status: 200, headers });
}

/** Before the file is returned: an export that can't be recorded isn't handed over. */
const recordExport = (
  ctx: Ctx,
  action: "report.export" | "run.export",
  target: AuditInput["target"],
  file: ExportFile,
  details: Record<string, unknown>,
) =>
  ctx.audit(ctx.deps.sql, {
    action,
    target,
    // Not the file name: it can hold a title from an unsaved definition.
    details: { ...details, bytes: file.bytes.byteLength },
  });

/** Busy answers carry Retry-After so clients back off. */
async function withRetryAfter<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HttpError && (err.code === "export_busy" || err.code === "busy"))
      ctx.headers.set("retry-after", "10");
    throw err;
  }
}

export function exportRoutes(handler: Handler) {
  return {
    "/api/reports/:id/export": {
      POST: handler(
        {
          access: "viewer",
          body: ReportExportRequestSchema,
          maxBodyBytes: MAX_EXPORT_REQUEST_BYTES,
          idleTimeout: 0,
        },
        (ctx, body) =>
          withRetryAfter(ctx, async () => {
            const id = idParam(ctx, "Report");
            const file = await ctx.deps.exports.fromReport(
              ctx.user as Actor,
              id,
              body,
              ctx.req.signal,
            );
            const target = { type: "report", id, name: file.report.name };
            await recordExport(ctx, "report.export", target, file, {
              format: body.format,
              blockId: body.blockId,
              unsavedChanges: file.draft,
            });
            return fileResponse(file);
          }),
      ),
    },
    "/api/runs/:id/export": {
      POST: handler(
        { access: "viewer", body: RunExportRequestSchema, idleTimeout: 0 },
        (ctx, body) =>
          withRetryAfter(ctx, async () => {
            const id = idParam(ctx, "Run");
            const file = await ctx.deps.exports.fromRun(
              ctx.user as Actor,
              id,
              body,
              ctx.req.signal,
            );
            const target = { type: "run", id, name: file.report.name };
            await recordExport(ctx, "run.export", target, file, {
              format: body.format,
              blockId: body.blockId,
              reportId: file.report.id,
            });
            return fileResponse(file);
          }),
      ),
    },
  };
}
