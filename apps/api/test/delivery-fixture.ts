/**
 * An app with a small model, one report and fakes for mail, Slack and webhooks. Jobs are driven
 * by hand (`fire`, `drain`), so tests control the order of runs, edits and attempts.
 */
import { join } from "node:path";
import {
  CHART_WRITE_VERSION,
  type ModelDefinition,
  type QueryResult,
  type QuerySpec,
  type RenderPayload,
  WRITE_FEATURES,
} from "@quackui/shared";
import { makeDb } from "../../../packages/query/test/fixtures.ts";
import type { DeliveryService } from "../src/delivery/service.ts";
import { HttpError } from "../src/http.ts";
import type { Loaded } from "../src/query/service.ts";
import type { QueryRunner } from "../src/runs/service.ts";
import { fakeNetwork, fakeSlack } from "./fake-network.ts";
import { fakeSmtp, readMail } from "./fake-smtp.ts";
import {
  everyoneId,
  reviewAll,
  type SourcesApp,
  sharedFolder,
  startSourcesApp,
} from "./fixtures.ts";
import { readJson, settlePasswords } from "./harness.ts";

export const SECRET_KEY = Buffer.from(new Uint8Array(32).fill(7)).toString("base64");
export const SIGNING = "signing-secret-0123456789";
export const PUBLIC_URL = "https://bi.example.com";

export const country = "d:shop.main.sales.country";
export const day = "d:shop.main.sales.day";
export const qty = "m:shop.main.sales.qty.sum";
export const cost = "m:shop.main.sales.cost.sum";

export type U = { id: string; email: string; cookie: string; name: string };
// biome-ignore lint/suspicious/noExplicitAny: test JSON
export type Any = any;

export const definition = (extra: object = {}) => ({
  filters: [],
  blocks: [
    {
      id: "t",
      type: "table",
      title: "Returns",
      columns: [country, qty],
      layout: { x: 0, y: 0, w: 400, h: 300 },
    },
    {
      id: "u",
      type: "table",
      title: "Second",
      columns: [country],
      layout: { x: 0, y: 400, w: 400, h: 300 },
    },
  ],
  ...extra,
});

/** What a current client declares it can save. */
export const WRITE = {
  chartWriteVersion: CHART_WRITE_VERSION,
  writeFeatures: [...WRITE_FEATURES],
};

export const alert = (a: object = {}) => ({
  blockId: "t",
  measure: qty,
  op: "gt",
  values: [100],
  mode: "on_change",
  ...a,
});

/** What the renderer client answers when the renderer is down. */
export const rendererUnavailable = async (): Promise<Uint8Array> => {
  throw new HttpError(503, "renderer_unavailable", "PDF export isn't available");
};

export const until = async <T>(fn: () => Promise<T | null | undefined | false>, ms = 30_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(100);
  }
};

export async function startDeliveryApp(
  env: Record<string, string> = {},
  opts: { jobs?: boolean } = {},
) {
  const net = fakeNetwork();
  const slack = fakeSlack();
  const handleAll = (r: Parameters<typeof slack>[0]) =>
    r.host.endsWith("slack.com") ? slack(r) : new Response(null, { status: 204 });
  net.handle(handleAll);
  const smtp = await fakeSmtp();
  const control = {
    /** Replaces a query's result, or throws in its place. */
    tweak: null as ((r: QueryResult, spec: QuerySpec) => QueryResult) | null,
    /** Runs before each query. */
    before: null as (() => Promise<void>) | null,
    pdf: async (_: RenderPayload): Promise<Uint8Array> => new TextEncoder().encode("%PDF-fake"),
    sent: [] as { queue: string; data: Any; options: Any }[],
  };
  const app: SourcesApp = await startSourcesApp(
    {
      QUACKUI_SECRET_KEY: SECRET_KEY,
      QUACKUI_PUBLIC_URL: PUBLIC_URL,
      QUACKUI_DELIVERY_TIMEOUT_S: "2",
      ...env,
    },
    false,
    { network: net.network, renderer: (p) => control.pdf(p), jobs: opts.jobs },
  );
  // Same-origin checks use the public address.
  const publicUrl = env.QUACKUI_PUBLIC_URL ?? PUBLIC_URL;
  const plain = app.req;
  const req: SourcesApp["req"] = (path, init = {}) =>
    plain(path, {
      ...init,
      headers: { ...(publicUrl ? { origin: publicUrl } : {}), ...(init.headers as object) },
    });
  const login = async (email: string, password: string) => {
    const r = await req("/api/auth/login", { json: { email, password } });
    return (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  };
  const wrapped = Object.assign(app, { req });
  wrapped.admin = await login("admin@quackui.local", "quackui-admin");
  const admin = () => wrapped.admin;

  if (!opts.jobs) {
    const boss = {
      send: async (queue: string, data: Any, options: Any) => {
        control.sent.push({ queue, data, options });
        return crypto.randomUUID();
      },
      getJobById: async () => null,
      previewSchedule: () => [new Date()],
      schedule: async () => {},
      unschedule: async () => {},
      getSchedules: async () => [],
    };
    app.runs.boss = boss as Any;
    app.deliveries.boss = boss as Any;
    app.passwordResets.boss = boss as Any;
  }
  const real = app.queries;
  const runner: QueryRunner = {
    loadPinned: (as, modelId) => real.loadPinned(as, modelId),
    prepare: (loaded: Loaded, spec, asOf) => {
      const p = real.prepare(loaded, spec, asOf);
      return {
        ...p,
        run: async (signal) => {
          await control.before?.();
          const r = await p.run(signal);
          return control.tweak ? control.tweak(r, spec) : r;
        },
      };
    },
  };
  (app.runs as Any).queries = runner;

  await makeDb(join(app.dataDir, "shop.duckdb"), [
    "CREATE TABLE sales (country VARCHAR, day DATE, qty INTEGER, cost INTEGER)",
    "INSERT INTO sales VALUES ('UK', current_date, 50, 46), ('FR', current_date, 80, 60)",
  ]);
  await app.sources.run();
  const { sources } = await readJson(await req("/api/sources", { cookie: admin() }));
  const d = await readJson(
    await req("/api/models/draft", {
      json: { sources: [{ sourceId: sources[0].id }] },
      cookie: admin(),
    }),
  );
  const everyone = await everyoneId(wrapped);
  const createModel = async (name: string, edit = (m: ModelDefinition) => m) => {
    const r = await req("/api/models", {
      json: { name, sources: d.sources, definition: edit(reviewAll(d.definition)) },
      cookie: admin(),
    });
    const b = await readJson(r);
    if (r.status !== 201) throw new Error(JSON.stringify(b));
    const share = (json: object) =>
      req(`/api/models/${b.model.id}/grants`, {
        method: "PUT",
        json: { groupIds: [everyone], ...json },
        cookie: admin(),
      });
    let shared = await share({});
    if (shared.status === 409)
      shared = await share({
        acknowledgeOverlap: (await readJson(shared)).error.details.overlaps,
      });
    if (shared.status !== 200) throw new Error(`share model: ${shared.status}`);
    return b.model.id as string;
  };

  const user = async (role: "admin" | "editor" | "viewer"): Promise<U> => {
    const email = `${role}-${crypto.randomUUID().slice(0, 8)}@x.io`;
    const name = `${role} ${email.slice(-12, -5)}`;
    const r = await req("/api/users", {
      json: { email, displayName: name, role, password: "password-123" },
      cookie: admin(),
    });
    const { user: u } = await readJson(r);
    await settlePasswords(app.sql);
    return { id: u.id, email, name, cookie: await login(email, "password-123") };
  };
  const group = async (name: string, members: U[]) => {
    const { group: g } = await readJson(
      await req("/api/groups", { json: { name }, cookie: admin() }),
    );
    for (const m of members)
      await req(`/api/groups/${g.id}/members`, { json: { userId: m.id }, cookie: admin() });
    return g.id as string;
  };
  const secure = async (modelId: string, rules: Record<string, object>) => {
    const enable = (json: object) =>
      req(`/api/models/${modelId}/row-security`, {
        method: "PUT",
        json: { enabled: true, ...json },
        cookie: admin(),
      });
    let r = await enable({});
    // Every model here reads the same table, so the overlap is expected.
    if (r.status === 409)
      r = await enable({ acknowledgeOverlap: (await readJson(r)).error.details.overlaps });
    if (r.status !== 200) throw new Error(`secure: ${r.status} ${await r.text()}`);
    for (const [g, rule] of Object.entries(rules)) {
      const x = await req(`/api/models/${modelId}/row-rules/${g}`, {
        method: "PUT",
        json: rule,
        cookie: admin(),
      });
      if (!x.ok) throw new Error(`rule: ${x.status} ${await x.text()}`);
    }
  };

  const destination = async (json: object) => {
    const r = await req("/api/destinations", { json, cookie: admin() });
    const b = await readJson(r);
    if (r.status !== 201) throw new Error(JSON.stringify(b));
    return b.destination.id as string;
  };
  const emailConfig = (extra: object = {}) => ({
    host: "127.0.0.1",
    port: smtp.port,
    tls: "none",
    from: "bi@corp.example",
    ...extra,
  });

  const folder = await sharedFolder(wrapped);
  const modelId = await createModel("Shop");
  const createReport = async (
    cookie: string,
    json: { name?: string; modelId?: string; folderId?: string; definition?: object } = {},
  ) => {
    const r = await req("/api/reports", {
      json: {
        name: `Report ${crypto.randomUUID().slice(0, 6)}`,
        modelId,
        folderId: folder,
        definition: definition(),
        ...WRITE,
        ...json,
      },
      cookie,
    });
    const b = await readJson(r);
    if (r.status !== 201) throw new Error(JSON.stringify(b));
    return b.report.id as string;
  };
  const mail = await destination({ type: "email", name: "Mail", config: emailConfig() });
  const chat = await destination({ type: "slack", name: "Chat", token: "xoxb-secret-token" });
  const hook = await destination({
    type: "webhook",
    name: "Hook",
    address: "https://hooks.test/in/url-token",
    signingSecret: SIGNING,
  });

  const schedule = async (reportId: string, cookie: string, json: object = {}): Promise<Any> => {
    const r = await req(`/api/reports/${reportId}/schedules`, {
      json: {
        name: `S ${crypto.randomUUID().slice(0, 6)}`,
        cron: "0 7 * * *",
        timezone: "UTC",
        ...json,
      },
      cookie,
    });
    const b = await readJson(r);
    if (r.status !== 201)
      throw Object.assign(new Error(b.error?.message), { status: r.status, body: b });
    return b.schedule;
  };
  /** Saves a schedule as it stands, with changes. */
  const save = (s: Any, cookie: string, json: object = {}) =>
    req(`/api/schedules/${s.id}`, {
      method: "PUT",
      json: { name: s.name, cron: s.cron, timezone: s.timezone, answers: s.answers, ...json },
      cookie,
    });

  let turn = 0;
  const fire = async (scheduleId: string): Promise<string> => {
    const job = `turn-${++turn}-${crypto.randomUUID()}`;
    await app.schedules.fire(job, scheduleId);
    const [r] = await app.sql`SELECT id FROM report_runs WHERE trigger_job_id = ${job}`;
    return r?.id as string;
  };
  /** Fires a turn and runs it to its end, without sending anything. */
  const run = async (scheduleId: string): Promise<string> => {
    const id = await fire(scheduleId);
    await app.runs.execute(id);
    return id;
  };
  const manual = async (reportId: string, cookie: string): Promise<string> => {
    const r = await readJson(await req(`/api/reports/${reportId}/runs`, { json: {}, cookie }));
    await app.runs.execute(r.run.id);
    return r.run.id;
  };
  const rows = (runId: string): Promise<Any[]> =>
    app.sql`SELECT * FROM deliveries WHERE run_id = ${runId} ORDER BY position, created_at`;
  /** One attempt of each pending delivery of a run. */
  const attempt = async (runId: string, service: DeliveryService = app.deliveries) => {
    for (const d of await rows(runId))
      if (d.status === "pending") await service.process(d.id, d.job_id);
    return rows(runId);
  };
  const alertOf = async (runId: string) => {
    const [r] = await app.sql`SELECT alert_result FROM report_runs WHERE id = ${runId}`;
    const v = r?.alert_result;
    return typeof v === "string" ? JSON.parse(v) : v;
  };
  const quiet = () => {
    net.reset();
    net.hosts.clear();
    net.handle(handleAll);
    smtp.mails.length = 0;
    smtp.script(undefined);
    control.tweak = null;
    control.before = null;
    control.sent.length = 0;
    control.pdf = async () => new TextEncoder().encode("%PDF-fake");
  };
  /** Makes the report's sum of qty this for every row. */
  const value = (n: number | null) => {
    control.tweak = (r) => {
      const i = r.columns.findIndex((c) => c.id === qty);
      return i < 0 ? r : { ...r, rows: r.rows.map((row) => row.map((v, j) => (j === i ? n : v))) };
    };
  };
  const failQuery = (message = "boom secret_table") => {
    control.tweak = (r, spec) => {
      if (spec.measures.includes(qty)) throw new HttpError(400, "query_failed", message);
      return r;
    };
  };
  const hooks = () => net.received.filter((r) => r.host === "hooks.test");
  const hookBodies = () => hooks().map((r) => JSON.parse(r.body));
  const mailTo = (to: string) => {
    const m = smtp.mails.filter((x) => x.to.includes(to)).at(-1);
    return m ? readMail(m) : null;
  };

  return {
    app: wrapped,
    req,
    admin,
    net,
    smtp,
    control,
    createModel,
    createReport,
    modelId,
    folder,
    user,
    group,
    secure,
    destination,
    emailConfig,
    mail,
    chat,
    hook,
    schedule,
    save,
    fire,
    run,
    manual,
    rows,
    attempt,
    alertOf,
    quiet,
    value,
    failQuery,
    hooks,
    hookBodies,
    mailTo,
    close: async () => {
      await app.close();
      net.close();
      smtp.close();
    },
  };
}

export type DeliveryApp = Awaited<ReturnType<typeof startDeliveryApp>>;
