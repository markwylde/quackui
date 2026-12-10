import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  MCP_MAX_BODY_BYTES,
  MCP_MAX_ROWS,
  MCP_PROTOCOL_VERSIONS,
  type ModelDefinition,
  type QueryResult,
  type TokenScope,
} from "@quackui/shared";
import { TOKEN_ROUTES } from "../src/auth/token-scopes.ts";
import { negotiateVersion } from "../src/mcp/protocol.ts";
import { listTools, shapeResult, toolNames, toolRoute } from "../src/mcp/tools.ts";
import { httpRequests } from "../src/metrics.ts";
import { until, WRITE } from "./delivery-fixture.ts";
import {
  everyoneId,
  makeDb,
  reviewAll,
  type SourcesApp,
  sharedFolder,
  startSourcesApp,
} from "./fixtures.ts";
import { hasDb, readJson, settlePasswords } from "./harness.ts";

// biome-ignore lint/suspicious/noExplicitAny: test JSON
type Any = any;

const names = (scopes: TokenScope[] | null) => listTools(scopes).map((t) => t.name);

describe("MCP tools table", () => {
  test("every tool mirrors a route open to tokens", () => {
    for (const name of toolNames) expect(TOKEN_ROUTES[toolRoute(name)]).toBeDefined();
    expect(TOKEN_ROUTES["POST /api/mcp"]).toBe("any");
  });

  test("tools/list follows the token's scopes, a write scope including its read scope", () => {
    expect(names(null)).toHaveLength(8);
    expect(names(["reports:read"])).toEqual(["list_reports", "get_report"]);
    expect(names(["runs:write"])).toEqual(["run_report", "get_run", "get_run_results"]);
    expect(names(["data:read"])).toEqual(["query_model"]);
    expect(names(["models:write"])).toEqual(["list_models", "describe_model"]);
    expect(names(["admin:write"])).toEqual([]);
  });

  test("only run_report is not read-only, and query inputs don't require defaulted fields", () => {
    const tools = listTools(null);
    for (const t of tools) expect(t.annotations.readOnlyHint).toBe(t.name !== "run_report");
    const query = tools.find((t) => t.name === "query_model")?.inputSchema as Any;
    expect(query.required).toEqual(["modelId", "spec"]);
    expect(query.properties.spec.required ?? []).not.toContain("dimensions");
  });

  test("versions: the client's when supported, else the newest", () => {
    expect(negotiateVersion("2025-03-26")).toBe("2025-03-26");
    expect(negotiateVersion("1999-01-01")).toBe(MCP_PROTOCOL_VERSIONS[0]);
    expect(negotiateVersion(undefined)).toBe(MCP_PROTOCOL_VERSIONS[0]);
  });

  test("results lose their SQL and keep at most the row cap", () => {
    const base = {
      columns: [],
      rowCount: 1200,
      truncated: false,
      sql: "SELECT 1",
      params: [1],
      durationMs: 1,
      cached: false,
      modelVersion: 1,
      ranAt: "now",
    };
    const big = shapeResult({
      ...base,
      rows: Array.from({ length: 1200 }, (_, i) => [i]),
      folds: [
        {
          field: "f",
          rows: [
            { row: 3, values: 2 },
            { row: MCP_MAX_ROWS, values: 2 },
          ],
        },
      ],
    } as QueryResult) as Any;
    expect(big.rows).toHaveLength(MCP_MAX_ROWS);
    expect([big.rowsReturned, big.rowsOmitted, big.rowCount]).toEqual([MCP_MAX_ROWS, 700, 1200]);
    expect(big.folds[0].rows).toEqual([{ row: 3, values: 2 }]);
    expect("sql" in big || "params" in big).toBe(false);
    const small = shapeResult({ ...base, rows: [[1]] } as QueryResult) as Any;
    expect(small.rows).toEqual([[1]]);
    expect("rowsOmitted" in small || "sql" in small).toBe(false);
  });
});

const D = (c: string) => `d:shop.main.orders.${c}`;
const region = D("region");
const code = D("code");
const amount = "m:shop.main.orders.amount.sum";
const cost = "m:shop.main.orders.cost.sum";

describe.skipIf(!hasDb)("MCP endpoint", () => {
  let app: SourcesApp;
  let model: string;
  let hiddenModel: string;
  let report: string;
  let promptReport: string;
  let privateReport: string;
  let codesReport: string;
  let folder: string;
  let source: string;
  type U = { id: string; cookie: string };
  let north: U;
  let northToken: string;
  let adminToken: string;

  const req = (path: string, init: RequestInit & { json?: unknown; cookie?: string } = {}) =>
    app.req(path, init);
  const body = async (p: Promise<Response>) => readJson(await p);
  const admin = () => app.admin;

  async function user(role: "admin" | "editor" | "viewer"): Promise<U> {
    const mail = `${role}-${crypto.randomUUID().slice(0, 8)}@x.io`;
    const r = await req("/api/users", {
      json: { email: mail, displayName: mail, role, password: "password-123" },
      cookie: admin(),
    });
    const { user: u } = await readJson(r);
    await settlePasswords(app.sql);
    return { id: u.id, cookie: (await app.login(mail, "password-123")).cookie ?? "" };
  }
  async function token(cookie: string, scopes?: TokenScope[]) {
    const r = await req("/api/tokens", {
      json: { name: "mcp", expiresInDays: 30, scopes },
      cookie,
    });
    expect(r.status).toBe(201);
    const b = await readJson(r);
    return { id: b.token.id as string, secret: b.secret as string };
  }

  /** A POST as an MCP client sends it: a token, no cookie, no Origin. */
  const post = (secret: string | null, message: unknown, headers: Record<string, string> = {}) =>
    fetch(`${app.base}/api/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(secret ? { authorization: `Bearer ${secret}` } : {}),
        ...headers,
      },
      body: typeof message === "string" ? message : JSON.stringify(message),
    });
  let seq = 0;
  const rpc = async (secret: string, method: string, params?: unknown) => {
    const r = await post(secret, { jsonrpc: "2.0", id: ++seq, method, params });
    expect(r.status).toBe(200);
    return readJson(r);
  };
  /** A tool call's result: its parsed JSON (or text) and whether it is an error. */
  const call = async (secret: string, name: string, args?: unknown) => {
    const b = await rpc(secret, "tools/call", { name, arguments: args });
    expect(b.error).toBeUndefined();
    const text = b.result.content[0].text as string;
    let value: Any = text;
    try {
      value = JSON.parse(text);
    } catch {}
    return { isError: b.result.isError === true, value };
  };
  /** The same endpoint over REST with the same token. */
  const rest = (secret: string, path: string, json?: unknown) =>
    fetch(`${app.base}${path}`, {
      method: json === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${secret}`,
        ...(json === undefined ? {} : { "content-type": "application/json" }),
      },
      body: json === undefined ? undefined : JSON.stringify(json),
    });

  beforeAll(async () => {
    app = await startSourcesApp({}, false, { jobs: true });
    await makeDb(join(app.dataDir, "shop.duckdb"), [
      `CREATE TABLE orders AS SELECT i AS id, 'c' || lpad(i::VARCHAR, 5, '0') AS code,
         CASE WHEN i % 2 = 0 THEN 'North' ELSE 'South' END AS region,
         i AS amount, i * 2 AS cost FROM range(1, 1201) t(i)`,
    ]);
    await app.sources.run();
    const { sources } = await body(req("/api/sources", { cookie: admin() }));
    source = sources[0].id;
    const d = await body(
      req("/api/models/draft", { json: { sources: [{ sourceId: source }] }, cookie: admin() }),
    );
    const definition = reviewAll(d.definition) as ModelDefinition;
    const make = async (name: string) =>
      (
        await body(
          req("/api/models", {
            json: { name, sources: d.sources, definition, ...WRITE },
            cookie: admin(),
          }),
        )
      ).model.id as string;
    model = await make("Shop");
    hiddenModel = await make("Shop hidden");
    const everyone = await everyoneId(app);
    await req(`/api/models/${model}/grants`, {
      method: "PUT",
      json: { groupIds: [everyone] },
      cookie: admin(),
    });

    north = await user("viewer");
    const group = (await body(req("/api/groups", { json: { name: "North" }, cookie: admin() })))
      .group.id;
    await req(`/api/groups/${group}/members`, { json: { userId: north.id }, cookie: admin() });
    const rule = await req(`/api/models/${model}/row-rules/${group}`, {
      method: "PUT",
      json: { conditions: [{ dimension: region, values: ["North"] }] },
      cookie: admin(),
    });
    expect(rule.status).toBe(200);
    const sec = await req(`/api/models/${model}/row-security`, {
      method: "PUT",
      json: { enabled: true },
      cookie: admin(),
    });
    expect(sec.status).toBe(200);
    // Everyone sees cost masked; admins see it in full.
    const col = await req(`/api/sources/${source}/column-security`, {
      method: "PUT",
      json: {
        schema: "main",
        table: "orders",
        column: "cost",
        grants: [{ groupId: everyone, level: "masked" }],
      },
      cookie: admin(),
    });
    expect(col.status).toBe(200);

    folder = await sharedFolder(app, "Team", "view");
    const newReport = async (name: string, extra: object, folderId: string | null = folder) =>
      (
        await body(
          req("/api/reports", {
            json: {
              name,
              modelId: model,
              ...(folderId ? { folderId } : {}),
              definition: {
                filters: [],
                blocks: [{ id: "t", type: "table", columns: [region, amount] }],
                ...extra,
              },
            },
            cookie: admin(),
          }),
        )
      ).report.id as string;
    report = await newReport("Revenue by region", {});
    promptReport = await newReport("Prompted", {
      filters: [
        {
          id: "p",
          field: region,
          op: "eq",
          values: [],
          prompt: { label: "Region", required: true },
        },
      ],
    });
    privateReport = await newReport("Admin only", {}, null);
    codesReport = await newReport("Codes", {
      blocks: [{ id: "c", type: "table", columns: [code, amount] }],
    });

    northToken = (await token(north.cookie)).secret;
    adminToken = (await token(admin())).secret;
  }, 120_000);
  afterAll(() => app?.close());

  describe("protocol", () => {
    test("initialize echoes a supported version, else answers the newest, without a session", async () => {
      const r = await post(northToken, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t" } },
      });
      expect(r.status).toBe(200);
      expect(r.headers.get("mcp-session-id")).toBeNull();
      const b = await readJson(r);
      expect(b.result.protocolVersion).toBe("2025-06-18");
      expect(b.result.capabilities.tools).toBeDefined();
      expect(b.result.serverInfo.name).toBe("quackui");
      expect(typeof b.result.serverInfo.version).toBe("string");
      expect(b.result.instructions).toContain("describe_model");
      const old = await rpc(northToken, "initialize", { protocolVersion: "1999-01-01" });
      expect(old.result.protocolVersion).toBe(MCP_PROTOCOL_VERSIONS[0]);
    });

    test("ping keeps a falsy id", async () => {
      const r = await post(northToken, { jsonrpc: "2.0", id: 0, method: "ping" });
      expect(await readJson(r)).toEqual({ jsonrpc: "2.0", id: 0, result: {} });
    });

    test("notifications and client responses get 202 with no body", async () => {
      for (const m of [
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 7, result: {} },
      ]) {
        const r = await post(northToken, m);
        expect(r.status).toBe(202);
        expect(await r.text()).toBe("");
      }
    });

    test("GET and DELETE answer 405 with Allow: POST", async () => {
      for (const method of ["GET", "DELETE"]) {
        const r = await fetch(`${app.base}/api/mcp`, {
          method,
          headers: { authorization: `Bearer ${northToken}` },
        });
        expect(r.status).toBe(405);
        expect(r.headers.get("allow")).toBe("POST");
      }
    });

    test("bad messages get JSON-RPC errors", async () => {
      const code = async (r: Response, status: number) => {
        expect(r.status).toBe(status);
        return (await readJson(r)).error.code;
      };
      expect(await code(await post(northToken, '{"jsonrpc":'), 400)).toBe(-32700);
      expect(
        await code(await post(northToken, [{ jsonrpc: "2.0", id: 1, method: "ping" }]), 400),
      ).toBe(-32600);
      expect(
        await code(await post(northToken, { jsonrpc: "2.0", id: null, method: "ping" }), 400),
      ).toBe(-32600);
      expect(await code(await post(northToken, { id: 1, method: "ping" }), 400)).toBe(-32600);
      const unknown = await post(northToken, { jsonrpc: "2.0", id: "x", method: "resources/list" });
      expect(unknown.status).toBe(200);
      expect(await readJson(unknown)).toMatchObject({ id: "x", error: { code: -32601 } });
      const empty = await post(northToken, { jsonrpc: "2.0", id: "", method: "ping" });
      expect(await readJson(empty)).toEqual({ jsonrpc: "2.0", id: "", result: {} });
      // A client's error response may carry a null id: accepted like any response.
      const answer = { jsonrpc: "2.0", id: null, error: { code: -32600, message: "no" } };
      expect((await post(northToken, answer)).status).toBe(202);
      expect((await rpc(northToken, "tools/call", { name: "drop_tables" })).error.code).toBe(
        -32602,
      );
      expect((await rpc(northToken, "tools/call", {})).error.code).toBe(-32602);
    });

    test("an unsupported protocol version header is 400; none is fine", async () => {
      const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
      expect((await post(northToken, ping, { "mcp-protocol-version": "1999-01-01" })).status).toBe(
        400,
      );
      expect((await post(northToken, ping, { "mcp-protocol-version": "2025-06-18" })).status).toBe(
        200,
      );
      // initialize negotiates whatever the header says.
      const r = await post(
        northToken,
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2099-01-01" } },
        { "mcp-protocol-version": "2099-01-01" },
      );
      expect(r.status).toBe(200);
      expect((await readJson(r)).result.protocolVersion).toBe(MCP_PROTOCOL_VERSIONS[0]);
    });

    test("a body over 1 MiB is refused", async () => {
      const big = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "ping",
        params: { pad: "x".repeat(MCP_MAX_BODY_BYTES) },
      });
      expect((await post(northToken, big)).status).toBe(413);
    });
  });

  describe("authentication", () => {
    const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} };
    const challenged = (r: Response) => {
      expect(r.status).toBe(401);
      expect(r.headers.get("www-authenticate")).toBe("Bearer");
    };

    test("no token is 401 with a bearer challenge, whatever cookie came", async () => {
      challenged(await post(null, init));
      challenged(await post(null, init, { cookie: north.cookie, origin: app.base }));
      const pending = await user("viewer");
      await app.sql`UPDATE users SET must_change_password = true WHERE id = ${pending.id}`;
      challenged(await post(null, init, { cookie: pending.cookie, origin: app.base }));
      challenged(await fetch(`${app.base}/api/mcp`, { headers: { cookie: north.cookie } }));
    });

    test("revoked and expired tokens are 401 with a bearer challenge", async () => {
      const revoked = await token(north.cookie);
      const del = await req(`/api/tokens/${revoked.id}`, {
        method: "DELETE",
        cookie: north.cookie,
      });
      expect(del.status).toBe(204);
      challenged(await post(revoked.secret, init));
      const expired = await token(north.cookie);
      await app.sql`UPDATE api_tokens SET expires_at = now() - interval '1 day'
        WHERE id = ${expired.id}`;
      challenged(await post(expired.secret, init));
      challenged(await post("quackui_pat_nope", init));
      const gone = await user("viewer");
      const goneToken = await token(gone.cookie);
      await app.sql`UPDATE users SET disabled_at = now() WHERE id = ${gone.id}`;
      challenged(await post(goneToken.secret, init));
    });

    test("a foreign or null Origin is 403; the public origin is served", async () => {
      expect((await post(northToken, init, { origin: "https://evil.example" })).status).toBe(403);
      expect((await post(northToken, init, { origin: "null" })).status).toBe(403);
      expect((await post(northToken, init, { origin: app.base })).status).toBe(200);
      // Authentication comes first: no token from a foreign page is still 401.
      challenged(await post(null, init, { origin: "https://evil.example" }));
      const get = await fetch(`${app.base}/api/mcp`, {
        headers: { authorization: `Bearer ${northToken}`, origin: "https://evil.example" },
      });
      expect(get.status).toBe(403);
    });

    test("any scope connects", async () => {
      const t = await token(north.cookie, ["runs:read"]);
      expect((await post(t.secret, init)).status).toBe(200);
    });
  });

  describe("scopes", () => {
    test("tools/list shows what the token's scopes allow", async () => {
      const list = async (secret: string) =>
        (await rpc(secret, "tools/list")).result.tools.map((t: { name: string }) => t.name);
      expect(await list(northToken)).toHaveLength(8);
      expect(await list((await token(north.cookie, ["reports:read"])).secret)).toEqual([
        "list_reports",
        "get_report",
      ]);
      expect(await list((await token(north.cookie, ["runs:write"])).secret)).toEqual([
        "run_report",
        "get_run",
        "get_run_results",
      ]);
    });

    test("a tool beyond the token's scopes is a tool error and runs nothing", async () => {
      const t = await token(north.cookie, ["reports:read"]);
      const logged = async () =>
        (await app.sql`SELECT count(*)::int AS n FROM query_log WHERE model_id = ${model}`)[0].n;
      const before = await logged();
      const out = await call(t.secret, "query_model", {
        modelId: model,
        spec: { dimensions: [region], measures: [amount] },
      });
      expect(out.isError).toBe(true);
      expect(out.value.message).toContain("data:read");
      expect(await logged()).toBe(before);
    });
  });

  describe("access", () => {
    test("row security limits query_model exactly as REST", async () => {
      const spec = { dimensions: [region], measures: [amount] };
      const out = await call(northToken, "query_model", { modelId: model, spec });
      expect(out.isError).toBe(false);
      expect(out.value.rows.map((r: unknown[]) => r[0])).toEqual(["North"]);
      const direct = await readJson(await rest(northToken, `/api/models/${model}/query`, { spec }));
      expect(out.value.rows).toEqual(direct.rows);
      const all = await call(adminToken, "query_model", { modelId: model, spec });
      expect(all.value.rows.map((r: unknown[]) => r[0]).sort()).toEqual(["North", "South"]);
    });

    test("tool calls aren't counted as requests to the routes they mirror", async () => {
      const labels = { method: "POST", route: "/api/models/:id/query", status: "200" };
      const before = httpRequests.get(labels);
      const mcp = { method: "POST", route: "/api/mcp", status: "200" };
      const mcpBefore = httpRequests.get(mcp);
      await call(northToken, "query_model", { modelId: model, spec: { measures: [amount] } });
      expect(httpRequests.get(labels)).toBe(before);
      expect(httpRequests.get(mcp)).toBe(mcpBefore + 1);
    });

    test("a model without a grant looks missing", async () => {
      for (const [name, args] of [
        ["describe_model", { modelId: hiddenModel }],
        ["query_model", { modelId: hiddenModel, spec: { measures: [amount] } }],
      ] as const) {
        const out = await call(northToken, name, args);
        expect(out.isError).toBe(true);
        expect(out.value.code).toBe("not_found");
      }
    });

    test("a hidden report or run looks missing", async () => {
      const r = await call(northToken, "get_report", { reportId: privateReport });
      expect([r.isError, r.value.code]).toEqual([true, "not_found"]);
      const started = await call(adminToken, "run_report", { reportId: privateReport });
      expect(started.isError).toBe(false);
      for (const name of ["get_run", "get_run_results"]) {
        const out = await call(northToken, name, { runId: started.value.run.id });
        expect([out.isError, out.value.code]).toEqual([true, "not_found"]);
      }
      const run = await call(northToken, "run_report", { reportId: privateReport });
      expect([run.isError, run.value.code]).toEqual([true, "not_found"]);
    });

    test("a masked column: describe_model leaves it out, query_model answers as REST", async () => {
      const mine = await call(northToken, "describe_model", { modelId: model });
      expect(mine.isError).toBe(false);
      expect(mine.value).toContain(amount);
      expect(mine.value).not.toContain(cost);
      const theirs = await call(adminToken, "describe_model", { modelId: model });
      expect(theirs.value).toContain(cost);
      const spec = { dimensions: [region], measures: [cost] };
      const out = await call(northToken, "query_model", { modelId: model, spec });
      const direct = await rest(northToken, `/api/models/${model}/query`, { spec });
      const b = await readJson(direct);
      if (direct.status === 200) {
        expect(out.isError).toBe(false);
        expect(out.value.rows).toEqual(b.rows);
      } else expect([out.isError, out.value.code]).toEqual([true, b.error.code]);
      const filtered = {
        measures: [amount],
        filters: [{ field: D("cost"), op: "gt", values: [0] }],
      };
      const viaMcp = await call(northToken, "query_model", { modelId: model, spec: filtered });
      const viaRest = await rest(northToken, `/api/models/${model}/query`, { spec: filtered });
      if (viaRest.status === 200) expect(viaMcp.value.rows).toEqual((await readJson(viaRest)).rows);
      else
        expect([viaMcp.isError, viaMcp.value.code]).toEqual([
          true,
          (await readJson(viaRest)).error.code,
        ]);
    });
  });

  describe("tools", () => {
    test("list_models, list_reports and get_report answer as REST", async () => {
      const models = await call(northToken, "list_models");
      expect(models.value).toEqual(await readJson(await rest(northToken, "/api/models")));
      expect(models.value.models.map((m: { id: string }) => m.id)).toEqual([model]);
      const found = await call(northToken, "list_reports", { query: "revenue" });
      expect(found.value).toEqual(await readJson(await rest(northToken, "/api/reports?q=revenue")));
      expect(found.value.reports.map((r: { id: string }) => r.id)).toEqual([report]);
      const inFolder = await call(northToken, "list_reports", { folderId: folder });
      expect(inFolder.value).toEqual(
        await readJson(await rest(northToken, `/api/reports?folderId=${folder}`)),
      );
      expect(inFolder.value.reports.length).toBeGreaterThan(0);
      const got = await call(northToken, "get_report", { reportId: report });
      expect(got.value).toEqual(await readJson(await rest(northToken, `/api/reports/${report}`)));
    });

    test("describe then query with the listed field ids", async () => {
      const described = (await call(northToken, "describe_model", { modelId: model }))
        .value as string;
      expect(described).toContain("Model: Shop");
      expect(described).toContain(region);
      const out = await call(northToken, "query_model", {
        modelId: model,
        spec: { dimensions: [region], measures: [amount] },
      });
      expect(out.isError).toBe(false);
      expect(out.value.columns.length).toBe(2);
    });

    test("bad arguments and invalid queries are tool errors the client can act on", async () => {
      const missing = await call(northToken, "query_model", { spec: {} });
      expect(missing.isError).toBe(true);
      expect(missing.value.message).toContain("modelId");
      const invalid = await call(northToken, "query_model", {
        modelId: model,
        spec: { dimensions: ["d:nope"], measures: [amount] },
      });
      expect(invalid.isError).toBe(true);
      const direct = await readJson(
        await rest(northToken, `/api/models/${model}/query`, {
          spec: { dimensions: ["d:nope"], measures: [amount] },
        }),
      );
      expect(invalid.value.code).toBe(direct.error.code);
      if (direct.error.details?.problems)
        expect(invalid.value.problems).toEqual(direct.error.details.problems);
    });

    test("omitted arguments mean none", async () => {
      const r = await post(northToken, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_models" },
      });
      expect((await readJson(r)).result.isError).toBeUndefined();
    });

    test("large results are cut to 500 rows, without SQL", async () => {
      const out = await call(adminToken, "query_model", {
        modelId: model,
        spec: { dimensions: [code], measures: [amount] },
      });
      expect(out.isError).toBe(false);
      expect(out.value.rows).toHaveLength(MCP_MAX_ROWS);
      expect([out.value.rowsReturned, out.value.rowsOmitted]).toEqual([MCP_MAX_ROWS, 700]);
      expect(out.value.rowCount).toBe(1200);
      expect(out.value.sql).toBeUndefined();
      expect(out.value.params).toBeUndefined();
    });

    test("describe_model works while a source isn't ready; query_model refuses as REST", async () => {
      await app.sql`UPDATE sources SET status = 'pending' WHERE id = ${source}`;
      try {
        const d = await call(adminToken, "describe_model", { modelId: model });
        expect(d.isError).toBe(false);
        expect(d.value).toContain(amount);
        const spec = { measures: [amount] };
        const q = await call(adminToken, "query_model", { modelId: model, spec });
        const direct = await readJson(
          await rest(adminToken, `/api/models/${model}/query`, { spec }),
        );
        expect([q.isError, q.value.code]).toEqual([true, direct.error.code]);
      } finally {
        await app.sql`UPDATE sources SET status = 'ready' WHERE id = ${source}`;
      }
    });
  });

  describe("runs", () => {
    const finished = (secret: string, runId: string) =>
      until(async () => {
        const r = await call(secret, "get_run", { runId });
        return r.value.run.status !== "queued" && r.value.run.status !== "running" && r.value;
      });

    test("run a report, poll it and fetch its results as the token's owner", async () => {
      const started = await call(northToken, "run_report", {
        reportId: promptReport,
        answers: { p: ["North"] },
      });
      expect(started.isError).toBe(false);
      const runId = started.value.run.id as string;
      const done = await finished(northToken, runId);
      expect(done.run.status).toBe("succeeded");
      expect(done.run.requestedBy.id).toBe(north.id);
      for (const q of done.run.queries) expect("sql" in q || "params" in q).toBe(false);
      const results = await call(northToken, "get_run_results", { runId });
      expect(results.value.results.length).toBeGreaterThan(0);
      for (const r of results.value.results) {
        expect(r.result.sql).toBeUndefined();
        expect(r.result.params).toBeUndefined();
        expect(r.result.rows.map((x: unknown[]) => x[0])).toEqual(["North"]);
      }
      const one = await call(northToken, "get_run_results", { runId, blockId: "t" });
      expect(one.value.results.every((r: { blockId: string }) => r.blockId === "t")).toBe(true);
      const none = await call(northToken, "get_run_results", { runId, blockId: "zzz" });
      expect(none.value.results).toEqual([]);
    });

    test("run results are cut to 500 rows per query, like query_model", async () => {
      const started = await call(adminToken, "run_report", { reportId: codesReport });
      const runId = started.value.run.id as string;
      expect((await finished(adminToken, runId)).run.status).toBe("succeeded");
      const out = await call(adminToken, "get_run_results", { runId, blockId: "c" });
      const direct = await readJson(await rest(adminToken, `/api/runs/${runId}/results`));
      const full = direct.results.find((r: { blockId: string }) => r.blockId === "c").result;
      expect(full.rows.length).toBeGreaterThan(MCP_MAX_ROWS);
      const cut = out.value.results[0].result;
      expect(cut.rows).toEqual(full.rows.slice(0, MCP_MAX_ROWS));
      expect([cut.rowsReturned, cut.rowsOmitted]).toEqual([
        MCP_MAX_ROWS,
        full.rows.length - MCP_MAX_ROWS,
      ]);
      expect(cut.sql).toBeUndefined();
    });

    test("a required prompt without an answer is the REST refusal", async () => {
      const out = await call(northToken, "run_report", { reportId: promptReport });
      expect([out.isError, out.value.code]).toEqual([true, "prompt_required"]);
    });

    test("another user's run data is withheld as over REST", async () => {
      const started = await call(adminToken, "run_report", { reportId: report });
      const runId = started.value.run.id as string;
      await finished(adminToken, runId);
      const out = await call(northToken, "get_run_results", { runId });
      const direct = await readJson(await rest(northToken, `/api/runs/${runId}/results`));
      expect(direct.dataWithheld).toBe(true);
      expect(out.value).toEqual(direct);
    });
  });
});
