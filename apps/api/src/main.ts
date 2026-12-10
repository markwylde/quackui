import { mkdirSync } from "node:fs";
import { hasPostgresExtension } from "@quackui/catalog";
import { reconcileAttributeValues } from "./access/attributes.ts";
import { createRoutes, notFound } from "./app.ts";
import { ensureBootstrapAdmin } from "./auth/bootstrap.ts";
import { PasswordResetService } from "./auth/password-reset.ts";
import { purgeEndedSessions, sessionPolicy } from "./auth/session.ts";
import { reconcileManagedMemberships, warnIfNoPasswordAdmin } from "./auth/sso.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { createSql, holdAdvisoryLock, LOCKS, waitForDatabase } from "./db.ts";
import { DestinationService } from "./delivery/destinations.ts";
import { DeliveryService } from "./delivery/service.ts";
import { ExportService } from "./export/service.ts";
import { startJobs } from "./jobs.ts";
import { log, setLogLevel } from "./log.ts";
import { migrate } from "./migrate.ts";
import { QueryService } from "./query/service.ts";
import { ScheduleService } from "./runs/schedules.ts";
import { RunService } from "./runs/service.ts";
import { startSamples } from "./samples.ts";
import { SourcesService, sweepIncoming } from "./sources/service.ts";

async function main() {
  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }
  setLogLevel(config.logLevel);

  const sql = createSql(config.databaseUrl);
  log.info("waiting for database");
  await waitForDatabase(sql);
  const applied = await migrate(sql);
  if (applied.length) log.info("applied migrations", { applied });
  await ensureBootstrapAdmin(sql, config);
  if (config.oidc) {
    log.info("single sign-on enabled", { issuer: config.oidc.issuer });
    await reconcileManagedMemberships(sql, config.oidc);
  }
  await reconcileAttributeValues(
    sql,
    config.oidc && { issuer: config.oidc.issuer, clientId: config.oidc.clientId },
  );
  await warnIfNoPasswordAdmin(sql, config.passwordLogin);
  const ended = await purgeEndedSessions(sql, sessionPolicy(config));
  if (ended) log.info("ended sessions the sign-in settings no longer allow", { ended });
  mkdirSync(config.uploadsDir, { recursive: true });
  mkdirSync(config.query.aggregates.dir, { recursive: true });
  const swept = sweepIncoming(config.uploadsDir);
  if (swept) log.info("removed abandoned uploads", { swept });
  // Workers read the directory from the environment; keep them on the configured one.
  process.env.QUACKUI_DUCKDB_EXTENSION_DIR = config.duckdbExtensionDir;
  if (!hasPostgresExtension(config.duckdbExtensionDir))
    log.warn("DuckDB's postgres extension is missing: Postgres sources can't be read", {
      dir: config.duckdbExtensionDir,
    });
  const sources = new SourcesService(sql, config);
  const queries = new QueryService(sql, config.query, sources);
  const runs = new RunService(sql, config.runs, queries);
  const schedules = new ScheduleService(sql, runs, config.publicUrl);
  const exports = new ExportService(sql, config.exports, queries);
  const destinations = new DestinationService(sql, config);
  const deliveries = new DeliveryService(sql, config, destinations, exports);
  const passwordResets = new PasswordResetService(sql, config, destinations);
  const boss = await startJobs(sql, sources, queries, runs, schedules, deliveries, passwordResets);

  let samples = { state: () => ({ status: "pending" as const }) } as ReturnType<
    typeof startSamples
  >;
  const server = Bun.serve({
    port: config.port,
    // Uploads stream through; the handler enforces the exact limit and answers 413.
    maxRequestBodySize: config.maxUploadBytes + 1024 * 1024,
    routes: createRoutes({
      sql,
      config,
      samples: () => samples.state(),
      sources,
      queries,
      runs,
      schedules,
      exports,
      destinations,
      deliveries,
      passwordResets,
    }),
    fetch: (req) => notFound(req),
    error: (err) => {
      log.error("server error", { err: String(err) });
      return new Response("Internal Server Error", { status: 500 });
    },
  });
  log.info("api listening", { port: server.port });
  samples = startSamples(config, { acquireLock: () => holdAdvisoryLock(sql, LOCKS.samples) });
  // Scan now (data files may already exist) and again once the samples are in place.
  const scan = () =>
    sources.requestScan().catch((err) => log.error("scan request failed", { err: String(err) }));
  void scan();
  void samples.done.then(scan);

  const shutdown = async (signal: string) => {
    log.info("shutting down", { signal });
    await server.stop();
    await boss.stop({ graceful: true, timeout: 5000 }).catch(() => {});
    // Counts already made are written before the pool closes.
    await runs.usage.flush();
    await queries.close();
    await sql.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  log.error("fatal", { err: String(err), stack: (err as Error)?.stack });
  process.exit(1);
});
