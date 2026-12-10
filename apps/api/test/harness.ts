import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import { createRoutes, notFound } from "../src/app.ts";
import { type AskProvider, createProvider } from "../src/ask/provider.ts";
import { type AskRateLimit, AskService } from "../src/ask/service.ts";
import { ensureBootstrapAdmin } from "../src/auth/bootstrap.ts";
import { type OidcFetch, OidcService } from "../src/auth/oidc.ts";
import { PasswordResetService } from "../src/auth/password-reset.ts";
import { purgeEndedSessions, sessionPolicy } from "../src/auth/session.ts";
import { type Config, loadConfig } from "../src/config.ts";
import { type Network, systemNetwork } from "../src/delivery/client.ts";
import { DestinationService } from "../src/delivery/destinations.ts";
import { DeliveryService } from "../src/delivery/service.ts";
import type { PdfRenderer } from "../src/export/renderer.ts";
import { ExportService } from "../src/export/service.ts";
import type { SampleState } from "../src/http.ts";
import { startJobs } from "../src/jobs.ts";
import { migrate } from "../src/migrate.ts";
import { QueryService } from "../src/query/service.ts";
import { ScheduleService } from "../src/runs/schedules.ts";
import { RunService } from "../src/runs/service.ts";
import { SourcesService } from "../src/sources/service.ts";

export const ADMIN = { email: "admin@quackui.local", password: "quackui-admin" };

const BASE_URL = process.env.TEST_DATABASE_URL;
export const hasDb = Boolean(BASE_URL);

/** Create an isolated database for one test file. */
export async function freshDatabase(): Promise<{
  sql: SQL;
  url: string;
  drop: () => Promise<void>;
}> {
  if (!BASE_URL) throw new Error("TEST_DATABASE_URL not set (run scripts/test.sh)");
  const admin = new SQL(BASE_URL, { max: 1 });
  const name = `t_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
  await admin.unsafe(`CREATE DATABASE ${name}`);
  const url = new URL(BASE_URL);
  url.pathname = `/${name}`;
  const sql = new SQL(url.toString(), { max: 10 });
  return {
    sql,
    url: url.toString(),
    drop: async () => {
      await sql.close();
      await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.close();
    },
  };
}

/** Act as if every user has already chosen their own password. */
export async function settlePasswords(sql: SQL) {
  await sql`UPDATE users SET must_change_password = false`;
}

export type TestApp = {
  sql: SQL;
  base: string;
  config: Config;
  samples: { state: SampleState };
  sources: SourcesService;
  queries: QueryService;
  runs: RunService;
  schedules: ScheduleService;
  exports: ExportService;
  destinations: DestinationService;
  deliveries: DeliveryService;
  passwordResets: PasswordResetService;
  /** pg-boss, when started with `jobs: true`. */
  boss: Awaited<ReturnType<typeof startJobs>> | null;
  /** fetch against the app with a same-origin Origin header on mutating requests. */
  req: (
    path: string,
    init?: RequestInit & { json?: unknown; cookie?: string },
  ) => Promise<Response>;
  login: (
    email: string,
    password: string,
    ip?: string,
  ) => Promise<{ res: Response; cookie: string | null }>;
  close: () => Promise<void>;
};

export async function startApp(
  env: Record<string, string> = {},
  opts: {
    jobs?: boolean;
    /** Route the OIDC provider's requests to a fake (test/fake-oidc.ts). */
    oidcFetch?: OidcFetch;
    /** Run against an existing database (e.g. to restart with other settings). */
    db?: Awaited<ReturnType<typeof freshDatabase>>;
    /** Stands in for the PDF renderer service. */
    renderer?: PdfRenderer;
    /** Stands in for DNS and the outside world (test/fake-network.ts). */
    network?: Network;
    /** Leave the default admin password needing a change, as on a real first boot. */
    keepPasswordChange?: boolean;
    /** Stands in for the AI provider (ask-your-data); asking is off without it unless config sets one. */
    askProvider?: AskProvider;
    askRate?: AskRateLimit;
  } = {},
): Promise<TestApp & { db: Awaited<ReturnType<typeof freshDatabase>>; oidc: OidcService | null }> {
  const db = opts.db ?? (await freshDatabase());
  // SSO needs QUACKUI_PUBLIC_URL; start listening first so it can be this server's own origin.
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    maxRequestBodySize: (Number(env.QUACKUI_MAX_UPLOAD_MB ?? 2048) + 1) * 1024 * 1024,
    fetch: (req) => notFound(req),
  });
  const base = `http://127.0.0.1:${server.port}`;
  const ssoEnv =
    env.QUACKUI_OIDC_ISSUER && !env.QUACKUI_PUBLIC_URL ? { QUACKUI_PUBLIC_URL: base } : {};
  const config = loadConfig({
    DATABASE_URL: db.url,
    QUACKUI_AGGREGATES_DIR: mkdtempSync(join(tmpdir(), "quackui-aggregates-")),
    ...ssoEnv,
    ...env,
  });
  const oidc = config.oidc ? new OidcService(config.oidc, opts.oidcFetch) : null;
  await migrate(db.sql);
  await ensureBootstrapAdmin(db.sql, config);
  if (!opts.keepPasswordChange) await settlePasswords(db.sql);
  await purgeEndedSessions(db.sql, sessionPolicy(config));
  const samples = { state: { status: "ready" } as SampleState };
  const sources = new SourcesService(db.sql, config, { introspectTimeoutMs: 60_000 });
  const queries = new QueryService(db.sql, config.query, sources);
  const runs = new RunService(db.sql, config.runs, queries);
  const schedules = new ScheduleService(db.sql, runs, config.publicUrl);
  const exports = new ExportService(db.sql, config.exports, queries, opts.renderer);
  const destinations = new DestinationService(db.sql, config, opts.network ?? systemNetwork);
  const deliveries = new DeliveryService(db.sql, config, destinations, exports);
  const passwordResets = new PasswordResetService(db.sql, config, destinations);
  const boss = opts.jobs
    ? await startJobs(db.sql, sources, queries, runs, schedules, deliveries, passwordResets)
    : null;
  server.reload({
    routes: createRoutes({
      sql: db.sql,
      config,
      samples: () => samples.state,
      sources,
      queries,
      runs,
      schedules,
      exports,
      destinations,
      deliveries,
      passwordResets,
      oidc,
      ...(opts.askProvider || opts.askRate
        ? {
            ask: new AskService(
              db.sql,
              opts.askProvider ?? createProvider(config.ai),
              queries,
              opts.askRate,
            ),
          }
        : {}),
    }),
    fetch: (req) => notFound(req),
  });

  const req: TestApp["req"] = (path, init = {}) => {
    const headers = new Headers(init.headers);
    const method = (init.method ?? (init.json !== undefined ? "POST" : "GET")).toUpperCase();
    if (!["GET", "HEAD"].includes(method) && !headers.has("origin")) headers.set("origin", base);
    if (init.json !== undefined) headers.set("content-type", "application/json");
    if (init.cookie) headers.set("cookie", init.cookie);
    return fetch(`${base}${path}`, {
      ...init,
      method,
      headers,
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
    });
  };

  const login: TestApp["login"] = async (email, password, ip) => {
    const headers: Record<string, string> = {};
    if (ip) headers["x-forwarded-for"] = ip;
    const res = await req("/api/auth/login", { json: { email, password }, headers });
    const set = res.headers.get("set-cookie");
    return { res, cookie: set ? (set.split(";")[0] ?? null) : null };
  };

  return {
    db,
    oidc,
    sql: db.sql,
    base,
    config,
    samples,
    sources,
    queries,
    runs,
    schedules,
    exports,
    destinations,
    deliveries,
    passwordResets,
    boss,
    req,
    login,
    close: async () => {
      server.stop(true);
      await boss?.stop({ graceful: false, timeout: 1000 }).catch(() => {});
      await sources.run().catch(() => {});
      await queries.close();
      // A borrowed database belongs to the caller.
      if (!opts.db) await db.drop();
    },
  };
}

/** Parse a JSON response body loosely for assertions. */
// biome-ignore lint/suspicious/noExplicitAny: test helper
export const readJson = (r: Response): Promise<any> => r.json();
