import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { createRoutes, notFound } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import type { AppDeps } from "../src/http.ts";
import { HttpError } from "../src/http.ts";
import {
  httpDuration,
  httpRequests,
  METRICS_CONTENT_TYPE,
  queryDuration,
  queryExecutions,
  recordDeliveryAttempt,
  recordRunEnd,
  renderMetrics,
  renderSnapshots,
  runsFinished,
} from "../src/metrics.ts";
import {
  bearerMatches,
  DB_GAUGE_ABANDON_MS,
  DB_GAUGE_TIMEOUT_MS,
  dbGauges,
} from "../src/metrics-routes.ts";
import { QueryService, queryOutcome } from "../src/query/service.ts";
import { ADMIN, hasDb, readJson, startApp, type TestApp } from "./harness.ts";

/** Parses the text format into `name{labels}` → value, checking every line is well formed. */
function parse(text: string): Map<string, number> {
  const out = new Map<string, number>();
  const typed = new Set<string>();
  for (const line of text.split("\n")) {
    if (!line) continue;
    const meta = /^# (HELP|TYPE) ([a-zA-Z_:][a-zA-Z0-9_:]*) (.+)$/.exec(line);
    if (meta) {
      if (meta[1] === "TYPE") {
        expect(["counter", "gauge", "histogram"]).toContain(meta[3] as string);
        typed.add(meta[2] as string);
      }
      continue;
    }
    const m =
      /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{(?:[a-zA-Z_][a-zA-Z0-9_]*="(?:[^"\\\n]|\\.)*",?)*\})? (\S+)$/.exec(
        line,
      );
    expect(m).not.toBeNull();
    const name = m?.[1] as string;
    const family = name.replace(/_(bucket|sum|count)$/, "");
    expect(typed.has(name) || typed.has(family)).toBe(true);
    out.set(`${name}${m?.[2] ?? ""}`, Number(m?.[3] === "+Inf" ? Infinity : m?.[3]));
  }
  return out;
}

/** Every label value of one family in a scrape. */
function labelValues(text: string, family: string, label: string): Set<string> {
  const values = new Set<string>();
  const re = new RegExp(`^${family}(?:_bucket|_sum|_count)?\\{([^}]*)\\}`, "gm");
  for (const m of text.matchAll(re)) {
    const v = new RegExp(`(?:^|,)${label}="((?:[^"\\\\]|\\\\.)*)"`).exec(m[1] as string)?.[1];
    if (v !== undefined) values.add(v);
  }
  return values;
}

describe("registry", () => {
  test("renders HELP, TYPE, escaped labels and cumulative histogram buckets", () => {
    const text = renderSnapshots([
      {
        name: "t_total",
        help: "A counter\nwith a newline and a \\ backslash.",
        type: "counter",
        samples: [{ labels: { a: 'say "hi"\\\n' }, value: 3 }],
      },
      { name: "t_gauge", help: "g", type: "gauge", samples: [{ labels: {}, value: Infinity }] },
    ]);
    expect(text).toBe(
      [
        "# HELP t_total A counter\\nwith a newline and a \\\\ backslash.",
        "# TYPE t_total counter",
        't_total{a="say \\"hi\\"\\\\\\n"} 3',
        "# HELP t_gauge g",
        "# TYPE t_gauge gauge",
        "t_gauge +Inf",
        "",
      ].join("\n"),
    );
  });

  test("histograms are cumulative with +Inf, _sum and _count; process metrics are present", () => {
    const bucket = (scrape: Map<string, number>, le: string) =>
      scrape.get(
        `quackui_report_run_duration_seconds_bucket{trigger="schedule",status="partial",le="${le}"}`,
      ) ?? 0;
    // Other suites in this process may have ended runs too: compare with before.
    const before = parse(renderMetrics());
    for (const ms of [5, 700, 5000]) recordRunEnd("schedule", "partial", ms);
    const scrape = parse(renderMetrics());
    const b = (le: string) => bucket(scrape, le) - bucket(before, le);
    expect(b("0.5")).toBe(1);
    expect(b("1") - b("0.5")).toBe(1);
    expect(b("5") - b("1")).toBe(1);
    expect(bucket(scrape, "+Inf")).toBe(
      scrape.get(
        'quackui_report_run_duration_seconds_count{trigger="schedule",status="partial"}',
      ) ?? -1,
    );
    for (const name of [
      "process_start_time_seconds",
      "process_resident_memory_bytes",
      "process_cpu_seconds_total",
    ])
      expect(scrape.get(name)).toBeGreaterThan(0);
  });

  test("run and delivery labels are clamped to their fixed sets", () => {
    const before = runsFinished.get({ trigger: "manual", status: "failed" });
    recordRunEnd("anything-else", "failed");
    recordRunEnd("manual", "running"); // not a final state: ignored
    expect(runsFinished.get({ trigger: "manual", status: "failed" })).toBe(before + 1);
    expect(runsFinished.get({ trigger: "manual", status: "running" })).toBe(0);
    recordDeliveryAttempt("carrier-pigeon", "failed");
    expect(labelValues(renderMetrics(), "quackui_delivery_attempts_total", "type")).not.toContain(
      "carrier-pigeon",
    );
  });

  test("query outcomes come from the error code", () => {
    const e = (code: string) => new HttpError(500, code, "x");
    expect(
      ["busy", "query_timeout", "cancelled", "query_too_large", "query_out_of_memory"].map((c) =>
        queryOutcome(e(c)),
      ),
    ).toEqual(["busy", "timeout", "cancelled", "too_large", "out_of_memory"]);
    expect(queryOutcome(e("source_not_ready"))).toBe("source_not_ready");
    expect(queryOutcome(e("query_failed"))).toBe("error");
    expect(queryOutcome(new Error("boom"))).toBe("error");
  });

  test("a query refused for lack of a slot counts as busy, with no duration", async () => {
    const q = new QueryService(
      {} as SQL,
      { concurrency: 1, queue: 0, timeoutMs: 1000 } as never,
      {
        requestScan: async () => {},
      } as never,
    );
    const release = await q.limiter.acquire();
    const before = queryExecutions.get({ outcome: "busy" });
    try {
      const err = await q.execute({} as never, {} as never).catch((x) => x);
      expect((err as HttpError).code).toBe("busy");
    } finally {
      release();
    }
    expect(queryExecutions.get({ outcome: "busy" })).toBe(before + 1);
    expect(queryDuration.count({ outcome: "busy" })).toBe(0);
    expect(renderMetrics()).toContain("quackui_query_running ");
  });

  test("bearer tokens: case-insensitive scheme, exact token", () => {
    const token = "t".repeat(20);
    expect(bearerMatches(`Bearer ${token}`, token)).toBe(true);
    expect(bearerMatches(`bearer ${token}`, token)).toBe(true);
    expect(bearerMatches(`Basic ${token}`, token)).toBe(false);
    expect(bearerMatches(`Bearer ${token}x`, token)).toBe(false);
    expect(bearerMatches(null, token)).toBe(false);
    expect(bearerMatches("Bearer", token)).toBe(false);
  });

  /** A stand-in for Bun.sql: `begin` runs its callback with a tag that answers `answer()`. */
  const fakeSql = (answer: () => Promise<unknown>) => {
    const counts = { begins: 0, queries: 0 };
    const tag = () => {
      counts.queries++;
      return answer();
    };
    const sql = Object.assign(tag, {
      begin: async (fn: (tx: typeof tag) => Promise<unknown>) => {
        counts.begins++;
        return fn(tag);
      },
    }) as unknown as SQL;
    return { sql, counts };
  };

  test("database gauges report cache size, active runs by status and pending deliveries", async () => {
    const { sql, counts } = fakeSql(async () => [
      { entries: 4, bytes: "2048", queued: 3, running: 0, pending: 2 },
    ]);
    const gauges = await dbGauges(sql);
    const body = parse(renderSnapshots(gauges ?? []));
    expect(Object.fromEntries(body)).toEqual({
      quackui_query_cache_entries: 4,
      quackui_query_cache_bytes: 2048,
      'quackui_report_runs_active{status="queued"}': 3,
      'quackui_report_runs_active{status="running"}': 0,
      quackui_deliveries_pending: 2,
    });
    // Reused for a while: no new read.
    expect(await dbGauges(sql)).toBe(gauges);
    // One transaction: the statement timeout, then one statement.
    expect(counts).toEqual({ begins: 1, queries: 2 });
  });

  test(
    "a stalled database: no gauges, one read however many scrapes wait, replaced once abandoned",
    async () => {
      const { sql, counts } = fakeSql(() => new Promise(() => {}));
      const started = Date.now();
      const [a, b] = await Promise.all([dbGauges(sql), dbGauges(sql)]);
      expect([a, b]).toEqual([null, null]);
      expect(Date.now() - started).toBeGreaterThanOrEqual(DB_GAUGE_TIMEOUT_MS - 50);
      expect(await dbGauges(sql)).toBeNull();
      expect(counts.begins).toBe(1);
      // A read hung past the abandon age is given up and a new one starts.
      expect(await dbGauges(sql, Date.now() + DB_GAUGE_ABANDON_MS)).toBeNull();
      expect(counts.begins).toBe(2);
    },
    DB_GAUGE_TIMEOUT_MS * 5,
  );

  test("a deadline that aborts a query's signal is a timeout, a cancel is not", () => {
    const err = new HttpError(499, "cancelled", "x");
    const deadline = new AbortController();
    deadline.abort("timeout");
    const cancelled = new AbortController();
    cancelled.abort("cancel");
    expect(queryOutcome(err, deadline.signal)).toBe("timeout");
    expect(
      queryOutcome(err, AbortSignal.any([new AbortController().signal, deadline.signal])),
    ).toBe("timeout");
    expect(queryOutcome(err, cancelled.signal)).toBe("cancelled");
    expect(queryOutcome(err)).toBe("cancelled");
  });
});

describe.skipIf(!hasDb)("GET /metrics", () => {
  const TOKEN = "metrics-token-0123456789";
  let app: TestApp;
  let open: TestApp;
  let off: TestApp;
  let admin: string;
  const scrape = (a: TestApp, headers: Record<string, string> = {}) =>
    fetch(`${a.base}/metrics`, { headers });

  beforeAll(async () => {
    app = await startApp({ QUACKUI_METRICS_TOKEN: TOKEN });
    open = await startApp({ QUACKUI_METRICS_TOKEN: "" });
    off = await startApp({ QUACKUI_METRICS: "false" });
    admin = (await app.login(ADMIN.email, ADMIN.password)).cookie ?? "";
  });
  afterAll(async () => {
    await Promise.all([app.close(), open.close(), off.close()]);
  });

  test("with the token: 200, the Prometheus content type and a well-formed body", async () => {
    const r = await scrape(app, { authorization: `bearer ${TOKEN}` });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe(METRICS_CONTENT_TYPE);
    expect(r.headers.get("content-type")?.startsWith("text/plain; version=0.0.4")).toBe(true);
    const body = parse(await r.text());
    expect(body.get("quackui_metrics_database_up")).toBe(1);
    expect(body.has("quackui_query_cache_entries")).toBe(true);
    expect(body.has("quackui_query_cache_bytes")).toBe(true);
    expect(body.has('quackui_report_runs_active{status="queued"}')).toBe(true);
    expect(body.has('quackui_report_runs_active{status="running"}')).toBe(true);
    expect(body.has("quackui_deliveries_pending")).toBe(true);
  });

  test("no token, a wrong one, a session or an API token: 401", async () => {
    expect((await scrape(app)).status).toBe(401);
    expect((await scrape(app, { authorization: "Bearer not-the-metrics-token" })).status).toBe(401);
    expect((await scrape(app, { cookie: admin })).status).toBe(401);
    const created = await app.req("/api/tokens", {
      json: { name: "script", expiresInDays: 30 },
      cookie: admin,
    });
    expect(created.status).toBe(201);
    const { secret } = await readJson(created);
    expect((await scrape(app, { authorization: `Bearer ${secret}` })).status).toBe(401);
  });

  test("no token configured: open on the API's own port; turned off: 404", async () => {
    expect((await scrape(open)).status).toBe(200);
    const unmatched = { method: "GET", route: "unmatched", status: "404" };
    const before = httpRequests.get(unmatched);
    expect((await scrape(off)).status).toBe(404);
    expect(httpRequests.get(unmatched)).toBe(before + 1);
  });

  test("requests are counted by route pattern; unknown paths as unmatched; scrapes not at all", async () => {
    const get = (labels: { method: string; route: string; status: string }) =>
      httpRequests.get(labels);
    const health = { method: "GET", route: "/api/health", status: "200" };
    const report = { method: "GET", route: "/api/reports/:id", status: "404" };
    const unauth = { method: "GET", route: "/api/reports/:id", status: "401" };
    const unmatched = { method: "GET", route: "unmatched", status: "404" };
    const before = [health, report, unauth, unmatched].map(get);
    const timed = httpDuration.count({ method: "GET", route: "/api/health" });
    const cookie = (await open.login(ADMIN.email, ADMIN.password)).cookie ?? "";
    await open.req("/api/health");
    for (let i = 0; i < 3; i++) await open.req(`/api/reports/${crypto.randomUUID()}`, { cookie });
    await open.req(`/api/reports/${crypto.randomUUID()}`);
    for (const path of ["/api/nope", "/api/..%2fmetrics", `/x/${crypto.randomUUID()}`])
      expect((await open.req(path)).status).toBe(404);
    expect([health, report, unauth, unmatched].map(get)).toEqual([
      (before[0] ?? 0) + 1,
      (before[1] ?? 0) + 3,
      (before[2] ?? 0) + 1,
      (before[3] ?? 0) + 3,
    ]);
    expect(httpDuration.count({ method: "GET", route: "/api/health" })).toBe(timed + 1);
    const text = await (await scrape(open)).text();
    expect(labelValues(text, "quackui_http_requests_total", "route")).not.toContain("/metrics");
  });

  test("every label value comes from its fixed set", async () => {
    // Something of everything: a query error, a 401, an unmatched path, a cancelled request.
    await open.req(`/api/models/${crypto.randomUUID()}/query`, { json: {} });
    await open.req("/api/does-not-exist");
    const ac = new AbortController();
    const pending = open.req("/api/health", { signal: ac.signal }).catch(() => null);
    ac.abort();
    await pending;
    const text = await (await scrape(open)).text();
    const allowed: Record<string, Record<string, RegExp | Set<string>>> = {
      quackui_http_requests_total: {
        method: new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "other"]),
        route: /^(unmatched|\/api(\/(:[a-zA-Z]+|[a-z0-9-]+))*)$/,
        status: /^[1-5]\d\d$/,
      },
      quackui_http_request_duration_seconds: {
        route: /^(\/api(\/(:[a-zA-Z]+|[a-z0-9-]+))*)$/,
      },
      quackui_query_executions_total: {
        outcome: new Set([
          "ok",
          "timeout",
          "cancelled",
          "busy",
          "too_large",
          "out_of_memory",
          "source_not_ready",
          "error",
        ]),
      },
      quackui_query_cache_requests_total: { result: new Set(["hit", "miss"]) },
      quackui_query_cache_evictions_total: { reason: new Set(["expired", "trimmed"]) },
      quackui_report_runs_total: {
        trigger: new Set(["manual", "schedule"]),
        status: new Set(["succeeded", "partial", "failed", "cancelled", "skipped"]),
      },
      quackui_report_runs_active: { status: new Set(["queued", "running"]) },
      quackui_delivery_attempts_total: {
        type: new Set(["email", "slack", "webhook", "other"]),
        outcome: new Set(["delivered", "retry", "failed", "cancelled"]),
      },
    };
    for (const [family, labels] of Object.entries(allowed))
      for (const [label, rule] of Object.entries(labels))
        for (const v of labelValues(text, family, label))
          expect({
            family,
            label,
            v,
            ok: rule instanceof Set ? rule.has(v) : rule.test(v),
          }).toEqual({ family, label, v, ok: true });
    // No identifiers anywhere: UUIDs, emails or SQL never appear in a label.
    for (const line of text.split("\n").filter((l) => !l.startsWith("#"))) {
      expect(line).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
      expect(line).not.toContain("@");
      expect(line).not.toMatch(/SELECT/i);
    }
  });
});

test("a database that can't be reached: the scrape still answers 200, with database_up 0", async () => {
  const sql = new SQL("postgres://x:y@127.0.0.1:1/none", { max: 1, connectionTimeout: 1 });
  const server = Bun.serve({
    port: 0,
    routes: createRoutes({
      sql,
      config: loadConfig({}),
      samples: () => ({ status: "disabled" }),
    } as AppDeps),
    fetch: (req) => notFound(req),
  });
  try {
    const r = await fetch(`http://127.0.0.1:${server.port}/metrics`);
    expect(r.status).toBe(200);
    const body = parse(await r.text());
    expect(body.get("quackui_metrics_database_up")).toBe(0);
    expect(body.has("quackui_query_cache_entries")).toBe(false);
    expect(body.get("process_resident_memory_bytes")).toBeGreaterThan(0);
  } finally {
    server.stop(true);
    await sql.close().catch(() => {});
  }
});
