import { z } from "zod";
import { QuerySpecSchema } from "./query.ts";
import { MAX_REPORT_SEARCH } from "./reports.ts";
import { RunAnswersSchema } from "./runs.ts";

/** MCP protocol versions QuackUI speaks, newest first. */
export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
/** Rows per query result a tool returns at most. */
export const MCP_MAX_ROWS = 500;
/** Largest MCP request body. */
export const MCP_MAX_BODY_BYTES = 1024 * 1024;

export const JSON_RPC_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;

const Id = (what: string) => z.uuid({ message: `${what} must be a UUID` });

/** Input of each MCP tool, by tool name. */
export const McpToolInputs = {
  list_models: z.strictObject({}),
  describe_model: z.strictObject({ modelId: Id("modelId").describe("The model's id") }),
  query_model: z.strictObject({
    modelId: Id("modelId").describe("The model's id"),
    spec: QuerySpecSchema.describe(
      "What to query: dimension and measure ids from describe_model, filters, sort and limit",
    ),
  }),
  list_reports: z.strictObject({
    query: z
      .string()
      .max(MAX_REPORT_SEARCH)
      .optional()
      .describe("Words to search report names, descriptions, tags and content for"),
    folderId: Id("folderId").optional().describe("Only reports in this folder"),
  }),
  get_report: z.strictObject({ reportId: Id("reportId").describe("The report's id") }),
  run_report: z.strictObject({
    reportId: Id("reportId").describe("The report's id"),
    answers: RunAnswersSchema.optional().describe("Prompt answers by report filter id"),
  }),
  get_run: z.strictObject({ runId: Id("runId").describe("The run's id") }),
  get_run_results: z.strictObject({
    runId: Id("runId").describe("The run's id"),
    blockId: z.string().min(1).max(100).optional().describe("Only this block's results"),
  }),
} as const;

export type McpToolName = keyof typeof McpToolInputs;
export const MCP_TOOL_NAMES = Object.keys(McpToolInputs) as McpToolName[];
