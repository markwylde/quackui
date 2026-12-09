import { z } from "zod";
import { QueryResultSchema, QuerySpecSchema } from "./query.ts";
import { MAX_REPORT_BLOCKS } from "./reports.ts";

export const MAX_QUERY_BATCH_REQUEST_BYTES = 8 * 1024 * 1024;
export const DEFAULT_QUERY_BATCH_TIMEOUT_S = 120;
export const MAX_QUERY_BATCH_SPECS = MAX_REPORT_BLOCKS * 4;

export const QueryBatchRequestSchema = z.object({
  expectedModelVersion: z.number().int().positive(),
  /** The report the batch is for: attributes it on File › Queries (admin-slow-queries). */
  reportId: z.uuid().optional(),
  specs: z
    .array(QuerySpecSchema)
    .min(1)
    .max(MAX_QUERY_BATCH_SPECS)
    .refine((specs) => new Set(specs.map((s) => s.timeZone ?? "UTC")).size === 1, {
      message: "Every query of a batch must name the same time zone",
    }),
});
export type QueryBatchRequest = z.infer<typeof QueryBatchRequestSchema>;

export const QueryBatchOutcomeSchema = z.union([
  z.object({ result: QueryResultSchema }),
  z.object({
    error: z.object({
      code: z.enum([
        "invalid_query",
        "query_too_large",
        "query_out_of_memory",
        "row_security_unreachable",
        "row_security_invalid",
        "column_masked",
      ]),
      message: z.string(),
      details: z.unknown().optional(),
    }),
  }),
]);
export type QueryBatchOutcome = z.infer<typeof QueryBatchOutcomeSchema>;

export const QueryBatchResponseSchema = z.object({
  outcomes: z.array(QueryBatchOutcomeSchema),
  completedAt: z.iso.datetime(),
});
export type QueryBatchResponse = z.infer<typeof QueryBatchResponseSchema>;
