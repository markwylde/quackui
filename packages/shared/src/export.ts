import { z } from "zod";
import {
  FilterValueSchema,
  type QueryResult,
  type ResolvedPeriodInfo,
  ResolvedPeriodSchema,
  ResultValueSchema,
  type RowScope,
} from "./query.ts";
import { type ReportDefinition, ReportDefinitionSchema } from "./reports.ts";
import { RunAnswersSchema, type RunPart } from "./runs.ts";

export const EXPORT_FORMATS = ["csv", "xlsx", "pdf"] as const;
export const ExportFormatSchema = z.enum(EXPORT_FORMATS);
export type ExportFormat = z.infer<typeof ExportFormatSchema>;

/** Response header carrying the export's warnings as URI-encoded JSON (`ExportNotice[]`). */
export const EXPORT_NOTICES_HEADER = "x-quackui-export-notices";
/** The notices header is cut to this many bytes; `truncated` notices say so. */
export const MAX_EXPORT_NOTICES_HEADER_BYTES = 6 * 1024;
export const MAX_EXPORT_REQUEST_BYTES = 2 * 1024 * 1024;

const FieldId = z.string().min(1).max(320);

export const DrillStepSchema = z.object({
  value: ResultValueSchema,
  filters: z.array(z.object({ field: FieldId, value: FilterValueSchema })).max(50),
});

export const DrillStateSchema = z.object({
  hierarchyId: z.string().min(1).max(320),
  field: FieldId,
  startIndex: z.number().int().min(0).max(100),
  steps: z.array(DrillStepSchema).max(50),
});

const onePerFormat = (
  body: { format: ExportFormat; blockId?: string | undefined },
  ctx: z.RefinementCtx,
) => {
  if (body.format === "csv" && !body.blockId)
    ctx.addIssue({ code: "custom", path: ["blockId"], message: "CSV export needs a block" });
  if (body.format === "pdf" && body.blockId)
    ctx.addIssue({ code: "custom", path: ["blockId"], message: "PDF export is whole-report only" });
};

export const ReportExportRequestSchema = z
  .object({
    format: ExportFormatSchema,
    blockId: z.string().min(1).max(100).optional(),
    /** The on-screen definition when it differs from the saved one (editors only). */
    definition: ReportDefinitionSchema.optional(),
    answers: RunAnswersSchema.default({}),
    /** Drill state by block id. */
    drill: z.record(z.string().max(100), DrillStateSchema.nullable()).default({}),
    /** Cross-filter selections by sending block id; applied like the viewer's (never saved). */
    selections: z
      .record(
        z.string().max(100),
        z.array(z.object({ field: FieldId, value: FilterValueSchema })).max(50),
      )
      .default({}),
    /** The period dates the screen shows, only to compare against (never used to query). */
    screenPeriods: z.array(ResolvedPeriodSchema).max(200).optional(),
  })
  .superRefine(onePerFormat);
export type ReportExportRequest = z.input<typeof ReportExportRequestSchema>;

export const RunExportRequestSchema = z
  .object({ format: ExportFormatSchema, blockId: z.string().min(1).max(100).optional() })
  .superRefine(onePerFormat);
export type RunExportRequest = z.input<typeof RunExportRequestSchema>;

export const EXPORT_NOTICE_CODES = [
  /** The query row cap cut a result. */
  "query_row_limit",
  /** A sheet or cell limit of the spreadsheet format cut the data. */
  "sheet_limit",
  /** The PDF row limit cut a table. */
  "pdf_row_limit",
  /** A block's query failed; its error is the message. */
  "block_failed",
  /** A block has no data to export (not set up, unavailable chart, waiting for a prompt...). */
  "block_unavailable",
  "sections_limited",
  /** A run kept no rows for the block. */
  "rows_not_kept",
  /** The caller's rows are limited by row security. */
  "rows_limited",
  /** Some columns are masked by column security. */
  "columns_masked",
  /** The file's period dates differ from those on the requester's screen. */
  "periods_differ",
  /** More notices were left out of the header. */
  "truncated",
] as const;
export type ExportNoticeCode = (typeof EXPORT_NOTICE_CODES)[number];

export type ExportNotice = { code: ExportNoticeCode; message: string; blockId?: string };

export function encodeExportNotices(notices: ExportNotice[]): string {
  const all = encodeURIComponent(JSON.stringify(notices));
  if (all.length <= MAX_EXPORT_NOTICES_HEADER_BYTES) return all;
  const kept: ExportNotice[] = [];
  const marker = (left: number): ExportNotice => ({
    code: "truncated",
    message: `${left} more ${left === 1 ? "warning" : "warnings"} not shown`,
  });
  for (const n of notices) {
    const next = encodeURIComponent(JSON.stringify([...kept, n, marker(notices.length)]));
    if (next.length > MAX_EXPORT_NOTICES_HEADER_BYTES) break;
    kept.push(n);
  }
  return encodeURIComponent(JSON.stringify([...kept, marker(notices.length - kept.length)]));
}

export function decodeExportNotices(header: string | null): ExportNotice[] {
  if (!header) return [];
  try {
    const parsed = JSON.parse(decodeURIComponent(header));
    return Array.isArray(parsed) ? (parsed as ExportNotice[]) : [];
  } catch {
    return [];
  }
}

/** A labelled fact for a file's information sheet or a PDF header ("Year: 2024"). */
export type ExportFact = { label: string; value: string };

/** What a render-only page needs to draw a report (design D3). */
export type RenderBlockData =
  | { status: "ok"; results: Partial<Record<RunPart, QueryResult>> }
  /** `omitted`: a run didn't keep its rows, so its tab's sections may be incomplete. */
  | { status: "unavailable"; message: string; omitted?: boolean };

/** The largest render job in MB: results, plus a report's images (20 MiB) as base64. */
export const RENDER_PAYLOAD_MB = 96;

export type RenderPayload = {
  title: string;
  /** "live" or "run". */
  source: "live" | "run";
  /** When the data was produced (ISO). */
  producedAt: string;
  facts: ExportFact[];
  periods: ResolvedPeriodInfo[];
  notices: ExportNotice[];
  rowScope?: RowScope;
  definition: ReportDefinition;
  /** By block id, for the blocks with data or a reason. */
  blocks: Record<string, RenderBlockData>;
  /** Field id to label. */
  labels: Record<string, string>;
  /** Rows per table or crosstab before the PDF row limit cuts it. */
  maxRows: number;
  /** Asset id to media type and base64 bytes, shown as data: URLs. */
  assets: Record<string, { type: string; data: string }>;
};
