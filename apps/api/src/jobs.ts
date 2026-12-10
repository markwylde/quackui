import type { SQL } from "bun";
import { fromBunSql, PgBoss } from "pg-boss";
import {
  AGGREGATE_BUILD_QUEUE,
  AGGREGATE_PURGE_QUEUE,
  AGGREGATE_RECONCILE_QUEUE,
} from "./aggregates/service.ts";
import { purgeAudit } from "./audit/routes.ts";
import {
  PASSWORD_RESET_QUEUE,
  PASSWORD_RESET_QUEUE_OPTIONS,
  type PasswordResetService,
  type ResetJob,
} from "./auth/password-reset.ts";
import { cleanupSessions } from "./auth/session.ts";
import { cleanupTokens } from "./auth/tokens.ts";
import { DELIVER_QUEUE, DELIVERIES_RECONCILE_QUEUE } from "./delivery/outbox.ts";
import type { DeliveryService } from "./delivery/service.ts";
import { log } from "./log.ts";
import { purgeQueryLog, sweepLostQueries } from "./query/monitor-routes.ts";
import type { QueryService } from "./query/service.ts";
import { purgeImages } from "./reports/images.ts";
import type { ScheduleService } from "./runs/schedules.ts";
import {
  RUN_QUEUE,
  RUNS_PURGE_QUEUE,
  RUNS_RECONCILE_QUEUE,
  type RunService,
  SCHEDULED_QUEUE,
  SCHEDULES_RECONCILE_QUEUE,
} from "./runs/service.ts";
import { cleanupShareLinks } from "./share/links.ts";
import type { SourcesService } from "./sources/service.ts";
import { purgeUsage } from "./usage/routes.ts";

export const CLEANUP_QUEUE = "auth.cleanup";
export const SCAN_QUEUE = "sources.scan";
export const IMAGES_PURGE_QUEUE = "report-images.purge";
export const AUDIT_PURGE_QUEUE = "audit.purge";
export const USAGE_PURGE_QUEUE = "usage.purge";
export const CACHE_PURGE_QUEUE = "query-cache.purge";
export const QUERY_LOG_SWEEP_QUEUE = "query-log.sweep";
export const QUERY_LOG_PURGE_QUEUE = "query-log.purge";

export async function startJobs(
  sql: SQL,
  sources: SourcesService,
  queries: QueryService,
  runs: RunService,
  schedules: ScheduleService,
  deliveries: DeliveryService,
  passwordResets: PasswordResetService,
): Promise<PgBoss> {
  const boss = new PgBoss({ db: fromBunSql(sql), schema: "pgboss" });
  boss.on("error", (err) => log.error("pg-boss error", { err: String(err) }));
  await boss.start();
  await boss.createQueue(CLEANUP_QUEUE);
  await boss.work(CLEANUP_QUEUE, async () => {
    await cleanupSessions(sql);
    await cleanupTokens(sql);
    await cleanupShareLinks(sql);
  });
  await boss.schedule(CLEANUP_QUEUE, "0 * * * *");

  await boss.createQueue(PASSWORD_RESET_QUEUE, PASSWORD_RESET_QUEUE_OPTIONS);
  await boss.work<ResetJob>(
    PASSWORD_RESET_QUEUE,
    { includeMetadata: true, localConcurrency: 2 },
    async ([job]) => {
      if (job)
        await passwordResets.process(
          job.data,
          job.retryCount >= PASSWORD_RESET_QUEUE_OPTIONS.retryLimit,
        );
    },
  );
  passwordResets.boss = boss;

  // At most one scan queued and one running.
  await boss.createQueue(SCAN_QUEUE, { policy: "stately" });
  await boss.work(SCAN_QUEUE, async () => {
    await sources.run();
    // Sources may have changed: rebuild stale aggregates that refresh themselves.
    const n = await queries.aggregates.refreshStale().catch((err) => {
      log.warn("could not refresh stale aggregates", { err: String(err) });
      return 0;
    });
    if (n) log.info("aggregate builds requested after a scan", { n });
  });
  await boss.schedule(SCAN_QUEUE, "*/10 * * * *");
  await boss.createQueue(CACHE_PURGE_QUEUE, { policy: "stately" });
  await boss.work(CACHE_PURGE_QUEUE, async () => {
    const out = await queries.purge();
    if (out.expired || out.trimmed) log.info("query cache purged", out);
  });
  await boss.schedule(CACHE_PURGE_QUEUE, "*/15 * * * *");

  // Query records: lost ones ended each minute, old ones deleted hourly (admin-slow-queries D8).
  await boss.createQueue(QUERY_LOG_SWEEP_QUEUE, { policy: "stately" });
  await boss.work(QUERY_LOG_SWEEP_QUEUE, async () => {
    const n = await sweepLostQueries(sql, queries.config.timeoutMs);
    if (n) log.warn("ended queries left running by a stopped instance", { n });
  });
  await boss.schedule(QUERY_LOG_SWEEP_QUEUE, "* * * * *");
  await boss.createQueue(QUERY_LOG_PURGE_QUEUE, { policy: "stately" });
  await boss.work(QUERY_LOG_PURGE_QUEUE, async () => {
    const n = await purgeQueryLog(sql);
    if (n) log.info("old query records purged", { n });
  });
  await boss.schedule(QUERY_LOG_PURGE_QUEUE, "37 * * * *");

  // Aggregate tables: one build at a time per instance, cleanup and recovery.
  const aggregates = queries.aggregates;
  aggregates.boss = boss;
  await boss.createQueue(AGGREGATE_BUILD_QUEUE, { retryLimit: 0 });
  await boss.work<{ buildId: string }>(
    AGGREGATE_BUILD_QUEUE,
    { localConcurrency: 1 },
    async ([job]) => {
      if (job) await aggregates.processBuild(job.data.buildId);
    },
  );
  await boss.createQueue(AGGREGATE_PURGE_QUEUE, { policy: "stately" });
  await boss.work(AGGREGATE_PURGE_QUEUE, async () => {
    const out = await aggregates.purge();
    if (out.files || out.folders) log.info("old aggregate files purged", out);
  });
  await boss.schedule(AGGREGATE_PURGE_QUEUE, "*/15 * * * *");
  await boss.createQueue(AGGREGATE_RECONCILE_QUEUE, { policy: "stately" });
  await boss.work(AGGREGATE_RECONCILE_QUEUE, async () => {
    const out = await aggregates.reconcile();
    if (out.interrupted || out.resent) log.warn("aggregate builds reconciled", out);
  });
  await boss.schedule(AGGREGATE_RECONCILE_QUEUE, "* * * * *");
  await aggregates
    .reconcile()
    .catch((err) => log.warn("could not reconcile aggregate builds", { err: String(err) }));

  await boss.createQueue(IMAGES_PURGE_QUEUE, { policy: "stately" });
  await boss.work(IMAGES_PURGE_QUEUE, async () => {
    const n = await purgeImages(sql);
    if (n) log.info("unused report images purged", { n });
  });
  await boss.schedule(IMAGES_PURGE_QUEUE, "29 * * * *");

  await boss.createQueue(AUDIT_PURGE_QUEUE, { policy: "stately" });
  await boss.work(AUDIT_PURGE_QUEUE, async () => {
    const n = await purgeAudit(sql);
    if (n) log.info("old audit entries purged", { n });
  });
  await boss.schedule(AUDIT_PURGE_QUEUE, "41 * * * *");

  await boss.createQueue(USAGE_PURGE_QUEUE, { policy: "stately" });
  await boss.work(USAGE_PURGE_QUEUE, async () => {
    const n = await purgeUsage(sql);
    if (n) log.info("old usage counts purged", { n });
  });
  await boss.schedule(USAGE_PURGE_QUEUE, "53 * * * *");

  sources.enqueue = async () => {
    await boss.send(SCAN_QUEUE, {});
  };

  // Report runs. Anything left running by the last process can't finish: end it before work starts.
  runs.boss = boss;
  deliveries.boss = boss;
  // Runs that end, interrupted ones included, queue deliveries: their queue must exist first.
  await boss.createQueue(DELIVER_QUEUE, { retryLimit: 0 });
  await boss.createQueue(DELIVERIES_RECONCILE_QUEUE, { policy: "stately" });
  const interrupted = await runs.reconcile(true);
  if (interrupted) log.warn("ended interrupted runs", { interrupted });
  await boss.createQueue(RUN_QUEUE, { retryLimit: 0 });
  await boss.createQueue(SCHEDULED_QUEUE, { retryLimit: 0 });
  await boss.createQueue(RUNS_RECONCILE_QUEUE, { policy: "stately" });
  await boss.createQueue(SCHEDULES_RECONCILE_QUEUE, { policy: "stately" });
  await boss.createQueue(RUNS_PURGE_QUEUE, { policy: "stately" });
  await schedules
    .reconcile()
    .catch((err) => log.error("schedule reconcile failed", { err: String(err) }));

  await boss.work<{ runId: string }>(
    RUN_QUEUE,
    { localConcurrency: runs.config.concurrency },
    async ([job]) => {
      if (job) await runs.execute(job.data.runId, job.signal);
    },
  );
  await boss.work<{ scheduleId: string }>(SCHEDULED_QUEUE, async ([job]) => {
    if (job) await schedules.fire(job.id, job.data.scheduleId);
  });
  await boss.work(RUNS_RECONCILE_QUEUE, async () => {
    const n = await runs.reconcile();
    if (n) log.warn("ended runs that could no longer finish", { n });
  });
  await boss.schedule(RUNS_RECONCILE_QUEUE, "* * * * *");
  await boss.work(SCHEDULES_RECONCILE_QUEUE, async () => {
    const out = await schedules.reconcile();
    if (out.added || out.removed) log.info("schedules reconciled", out);
  });
  await boss.schedule(SCHEDULES_RECONCILE_QUEUE, "*/5 * * * *");
  await boss.work(RUNS_PURGE_QUEUE, async () => {
    const n = await runs.purge();
    if (n) log.info("old runs purged", { n });
  });
  await boss.schedule(RUNS_PURGE_QUEUE, "17 * * * *");

  const unsent = await deliveries.reconcile(true);
  if (unsent) log.info("queued unsent deliveries again", { unsent });
  await boss.work<{ deliveryId: string }>(
    DELIVER_QUEUE,
    { localConcurrency: deliveries.config.deliveries.concurrency },
    async ([job]) => {
      if (job) await deliveries.process(job.data.deliveryId, job.id);
    },
  );
  await boss.work(DELIVERIES_RECONCILE_QUEUE, async () => {
    const n = await deliveries.reconcile();
    if (n) log.warn("queued deliveries whose job was lost", { n });
  });
  await boss.schedule(DELIVERIES_RECONCILE_QUEUE, "* * * * *");
  return boss;
}
