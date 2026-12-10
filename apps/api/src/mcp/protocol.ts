import { JSON_RPC_ERRORS, MCP_PROTOCOL_VERSIONS } from "@quackui/shared";
import type { Ctx } from "../http.ts";
import type { Dispatch } from "./dispatch.ts";
import { callTool, isToolName, listTools } from "./tools.ts";

type JsonRpcId = string | number;

/** What the endpoint sends back: a JSON-RPC body and its HTTP status, or nothing (202). */
export type McpReply = { status: number; body: unknown } | { status: 202; body: null };

const INSTRUCTIONS =
  "QuackUI reports and models, with your own access. Find a model with list_models, read its fields with describe_model, then query_model with those field ids. Saved reports: list_reports, get_report, run_report, then get_run until it finishes and get_run_results.";

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isId = (v: unknown): v is JsonRpcId => typeof v === "string" || typeof v === "number";

const error = (status: number, id: JsonRpcId | null, code: number, message: string): McpReply => ({
  status,
  body: { jsonrpc: "2.0", id, error: { code, message } },
});

const result = (id: JsonRpcId, value: unknown): McpReply => ({
  status: 200,
  body: { jsonrpc: "2.0", id, result: value },
});

/** The version to answer `initialize` with: the client's when supported, else our newest. */
export function negotiateVersion(requested: unknown): string {
  return typeof requested === "string" &&
    (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : MCP_PROTOCOL_VERSIONS[0];
}

/** Handles one JSON-RPC message (as raw text) from an authenticated token (mcp-server D1). */
export async function handleMessage(
  ctx: Ctx,
  dispatch: Dispatch,
  raw: string,
  /** The `MCP-Protocol-Version` header, if sent. */
  version: string | null = null,
): Promise<McpReply> {
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return error(400, null, JSON_RPC_ERRORS.parse, "Parse error");
  }
  if (!isObject(msg) || msg.jsonrpc !== "2.0")
    return error(400, null, JSON_RPC_ERRORS.invalidRequest, "Expected one JSON-RPC 2.0 message");

  const hasId = Object.hasOwn(msg, "id");
  // A response to something we asked (we never ask): accepted, nothing to say. An error
  // response may carry a null id.
  if (msg.method === undefined && hasId && ("result" in msg || "error" in msg))
    return { status: 202, body: null };
  if (hasId && !isId(msg.id))
    return error(
      400,
      null,
      JSON_RPC_ERRORS.invalidRequest,
      "A request id must be a string or number",
    );
  if (typeof msg.method !== "string")
    return error(
      400,
      hasId ? (msg.id as JsonRpcId) : null,
      JSON_RPC_ERRORS.invalidRequest,
      "Missing method",
    );
  // `initialize` negotiates the version, so only later messages must name one we speak.
  if (
    msg.method !== "initialize" &&
    version !== null &&
    !(MCP_PROTOCOL_VERSIONS as readonly string[]).includes(version)
  )
    return error(
      400,
      hasId ? (msg.id as JsonRpcId) : null,
      JSON_RPC_ERRORS.invalidRequest,
      `Unsupported MCP protocol version: ${version}`,
    );
  // A notification: accepted, nothing to say.
  if (!hasId) return { status: 202, body: null };

  const id = msg.id as JsonRpcId;
  const params = isObject(msg.params) ? msg.params : {};
  switch (msg.method) {
    case "initialize":
      return result(id, {
        protocolVersion: negotiateVersion(params.protocolVersion),
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "quackui", version: process.env.QUACKUI_VERSION || "0.0.0" },
        instructions: INSTRUCTIONS,
      });
    case "ping":
      return result(id, {});
    case "tools/list":
      return result(id, { tools: listTools(ctx.tokenScopes) });
    case "tools/call": {
      const name = params.name;
      if (typeof name !== "string" || !name)
        return error(200, id, JSON_RPC_ERRORS.invalidParams, "Missing tool name");
      if (!isToolName(name))
        return error(200, id, JSON_RPC_ERRORS.invalidParams, `Unknown tool: ${name}`);
      return result(id, await callTool(ctx, dispatch, name, params.arguments));
    }
    default:
      return error(200, id, JSON_RPC_ERRORS.methodNotFound, `Method not found: ${msg.method}`);
  }
}
