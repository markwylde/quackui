import { askCatalog, askModel } from "@quackui/report";
import {
  type Catalog,
  MCP_MAX_ROWS,
  McpToolInputs,
  type McpToolName,
  type ModelDetailResponse,
  type QueryResult,
  scopeAllows,
  type TokenScope,
} from "@quackui/shared";
import { z } from "zod";
import { TOKEN_ROUTES } from "../auth/token-scopes.ts";
import type { Ctx } from "../http.ts";
import { measureKindsOf } from "../reports/routes.ts";
import { parseJson } from "../sources/repo.ts";
import type { Dispatch, RouteOutcome } from "./dispatch.ts";

/** What a tool call gives the client: JSON (or the catalog's text), or an error it can act on. */
export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

type Input<N extends McpToolName> = z.output<(typeof McpToolInputs)[N]>;

type Tool<N extends McpToolName> = {
  description: string;
  /** The REST route the tool mirrors; its token scope is the tool's. */
  route: string;
  readOnly: boolean;
  run: (ctx: Ctx, input: Input<N>, dispatch: Dispatch) => Promise<RouteOutcome | string>;
};

type QueryResultOut = Omit<QueryResult, "sql" | "params"> & {
  rowsReturned?: number;
  rowsOmitted?: number;
};

/** A query result as tools return it: no SQL, at most MCP_MAX_ROWS rows (mcp-server D5). */
export function shapeResult(result: QueryResult): QueryResultOut {
  const { sql: _sql, params: _params, ...rest } = result;
  if (rest.rows.length <= MCP_MAX_ROWS) return rest;
  const out: QueryResultOut = {
    ...rest,
    rows: rest.rows.slice(0, MCP_MAX_ROWS),
    rowsReturned: MCP_MAX_ROWS,
    rowsOmitted: rest.rows.length - MCP_MAX_ROWS,
  };
  if (rest.folds)
    out.folds = rest.folds.map((f) => ({ ...f, rows: f.rows.filter((r) => r.row < MCP_MAX_ROWS) }));
  return out;
}

/** Leaves a successful answer's value to `fn`. */
const mapOk = (o: RouteOutcome, fn: (v: unknown) => unknown): RouteOutcome =>
  o.ok ? { ok: true, value: fn(o.value) } : o;

type RunAnswer = { run: { queries?: Record<string, unknown>[] } & Record<string, unknown> };

/** A run without the SQL and parameters of its queries. */
function withoutSql(value: unknown): unknown {
  const r = value as RunAnswer;
  if (!r?.run?.queries) return value;
  return {
    ...r,
    run: {
      ...r.run,
      queries: r.run.queries.map(({ sql: _s, params: _p, ...q }) => q),
    },
  };
}

const TOOLS: { [N in McpToolName]: Tool<N> } = {
  list_models: {
    description: "List the models you can query, with their ids, names and descriptions.",
    route: "GET /api/models",
    readOnly: true,
    run: (ctx, _input, dispatch) => dispatch(ctx, "GET /api/models"),
  },
  describe_model: {
    description:
      "Describe a model: its tables and every field you can use (id, label, role, kind, table, folder, aggregation). Use the field ids in query_model.",
    route: "GET /api/models/:id",
    readOnly: true,
    run: async (ctx, input, dispatch) => {
      const got = await dispatch(ctx, "GET /api/models/:id", { id: input.modelId });
      if (!got.ok) return got;
      const detail = got.value as ModelDetailResponse;
      const definition = askModel(
        detail.version.definition,
        new Set(detail.columnScope?.masked ?? []),
      );
      const catalogs = await sourceCatalogs(ctx, detail.version.sources);
      return askCatalog(definition, {
        name: detail.model.name,
        description: detail.model.description,
        kinds: measureKindsOf(definition, (alias) => catalogs.get(alias)),
      });
    },
  },
  query_model: {
    description:
      "Query a model: group measures by dimensions, with filters, sort and limit. Returns columns and rows (at most 500). Call describe_model first for field ids.",
    route: "POST /api/models/:id/query",
    readOnly: true,
    run: async (ctx, input, dispatch) =>
      mapOk(
        await dispatch(
          ctx,
          "POST /api/models/:id/query",
          { id: input.modelId },
          {
            body: { spec: input.spec },
          },
        ),
        (v) => shapeResult(v as QueryResult),
      ),
  },
  list_reports: {
    description: "List the reports you can view, optionally searching them or one folder.",
    route: "GET /api/reports",
    readOnly: true,
    run: (ctx, input, dispatch) =>
      dispatch(
        ctx,
        "GET /api/reports",
        {},
        {
          query: { q: input.query, folderId: input.folderId },
        },
      ),
  },
  get_report: {
    description: "Get a report: its name, description, blocks, filters and prompts.",
    route: "GET /api/reports/:id",
    readOnly: true,
    run: (ctx, input, dispatch) => dispatch(ctx, "GET /api/reports/:id", { id: input.reportId }),
  },
  run_report: {
    description:
      "Start a run of a report, with answers to its prompts. Poll get_run until it finishes, then read get_run_results.",
    route: "POST /api/reports/:id/runs",
    readOnly: false,
    run: async (ctx, input, dispatch) =>
      mapOk(
        await dispatch(
          ctx,
          "POST /api/reports/:id/runs",
          { id: input.reportId },
          {
            body: input.answers ? { answers: input.answers } : {},
          },
        ),
        withoutSql,
      ),
  },
  get_run: {
    description: "Get a run's status, timings and the state of each of its queries.",
    route: "GET /api/runs/:id",
    readOnly: true,
    run: async (ctx, input, dispatch) =>
      mapOk(await dispatch(ctx, "GET /api/runs/:id", { id: input.runId }), withoutSql),
  },
  get_run_results: {
    description:
      "Get a finished run's results: each block query's columns and rows (at most 500 each), optionally for one block.",
    route: "GET /api/runs/:id/results",
    readOnly: true,
    run: async (ctx, input, dispatch) =>
      mapOk(await dispatch(ctx, "GET /api/runs/:id/results", { id: input.runId }), (v) => {
        const r = v as { results: { blockId: string; result: QueryResult }[] };
        return {
          ...r,
          results: r.results
            .filter((x) => input.blockId === undefined || x.blockId === input.blockId)
            .map((x) => ({ ...x, result: shapeResult(x.result) })),
        };
      }),
  },
};

/** Stored catalogs of a model's bound sources, by alias: metadata for measure kinds only. */
async function sourceCatalogs(
  ctx: Ctx,
  sources: { alias: string; sourceId: string }[],
): Promise<Map<string, Catalog>> {
  const out = new Map<string, Catalog>();
  if (!sources.length) return out;
  const { sql } = ctx.deps;
  const rows: { source_id: string; catalog: unknown }[] = await sql`
    SELECT source_id, catalog FROM source_catalogs
    WHERE source_id IN ${sql(sources.map((s) => s.sourceId))}`;
  for (const s of sources) {
    const c = parseJson<Catalog>(rows.find((r) => r.source_id === s.sourceId)?.catalog);
    if (c) out.set(s.alias, c);
  }
  return out;
}

export const toolNames = Object.keys(TOOLS) as McpToolName[];

export const isToolName = (name: unknown): name is McpToolName =>
  typeof name === "string" && Object.hasOwn(TOOLS, name);

/** The REST route a tool mirrors. */
export const toolRoute = (name: McpToolName) => TOOLS[name].route;

/** Whether a token's scopes (null: unlimited) allow a tool: its mirrored route's scope. */
export function toolAllowed(name: McpToolName, scopes: readonly TokenScope[] | null): boolean {
  const scope = TOKEN_ROUTES[TOOLS[name].route];
  if (scope === undefined) return false;
  if (scope === "any") return true;
  return [scope].flat().some((s) => scopeAllows(scopes, s));
}

/** The tools a token may call, as `tools/list` describes them. */
export function listTools(scopes: readonly TokenScope[] | null) {
  return toolNames
    .filter((name) => toolAllowed(name, scopes))
    .map((name) => {
      const tool = TOOLS[name];
      return {
        name,
        description: tool.description,
        inputSchema: z.toJSONSchema(McpToolInputs[name], {
          io: "input",
          unrepresentable: "any",
        }),
        annotations: { readOnlyHint: tool.readOnly },
      };
    });
}

const text = (value: unknown): ToolResult["content"] => [
  { type: "text", text: typeof value === "string" ? value : JSON.stringify(value) },
];

const toolError = (error: { code: string; message: string; problems?: unknown }): ToolResult => ({
  content: text(error),
  isError: true,
});

/** Runs a tool; refusals and bad arguments become tool errors the client can correct. */
export async function callTool(
  ctx: Ctx,
  dispatch: Dispatch,
  name: McpToolName,
  args: unknown,
): Promise<ToolResult> {
  const parsed = McpToolInputs[name].safeParse(args ?? {});
  if (!parsed.success)
    return toolError({
      code: "bad_request",
      message: parsed.error.issues
        .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
        .join("; "),
    });
  const tool = TOOLS[name] as Tool<McpToolName>;
  const out = await tool.run(ctx, parsed.data as Input<McpToolName>, dispatch);
  if (typeof out === "string") return { content: text(out) };
  return out.ok ? { content: text(out.value) } : toolError(out.error);
}
