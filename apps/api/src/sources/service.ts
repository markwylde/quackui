import { readdirSync, statSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import {
  discover,
  fileFormat,
  fingerprint,
  formatOfName,
  type IntrospectResult,
  isContained,
} from "@quackui/catalog";
import { CATALOG_EVIDENCE_VERSION, type Catalog } from "@quackui/shared";
import type { SQL } from "bun";
import type { Config } from "../config.ts";
import { holdSourceLock, LOCKS, tryAdvisoryLock } from "../db.ts";
import { log } from "../log.ts";
import { csvSettingsOf, type SourceRow } from "./repo.ts";
import type { WorkerReply, WorkerRequest } from "./worker.ts";

export const INTROSPECT_TIMEOUT_MS = 5 * 60_000;
export const STRUCTURE_TIMEOUT_MS = 30_000;
export const INCOMING_MAX_AGE_MS = 60 * 60_000;
const SCAN_STALE = "15 minutes";

export class WorkerTimeout extends Error {}

/** Run one catalog operation in a Worker, terminating it on timeout. */
export function runCatalogWorker<T>(req: WorkerRequest, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const worker = new Worker(new URL("./worker.ts", import.meta.url).href);
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new WorkerTimeout("timed out"));
    }, timeoutMs);
    const finish = (fn: () => void) => {
      clearTimeout(timer);
      worker.terminate();
      fn();
    };
    worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as WorkerReply;
      finish(() => (msg.ok ? resolve(msg.result as T) : reject(new Error(msg.error))));
    };
    worker.onerror = (ev) => finish(() => reject(new Error(String(ev.message ?? ev))));
    worker.postMessage(req);
  });
}

export type SourcesOptions = {
  introspectTimeoutMs?: number;
  /** How a scan is requested; the API wires this to pg-boss. Defaults to running in-process. */
  enqueue?: () => Promise<void>;
};

export class SourcesService {
  private running: Promise<void> | null = null;
  private again = false;
  enqueue: (() => Promise<void>) | undefined;

  constructor(
    private readonly sql: SQL,
    private readonly config: Pick<Config, "dataDir" | "uploadsDir">,
    private readonly opts: SourcesOptions = {},
  ) {
    this.enqueue = opts.enqueue;
  }

  /** True while a scan runs anywhere or a requested scan hasn't run yet (bounded, so a lost job
   * can't make the UI poll forever). */
  async isScanning(): Promise<boolean> {
    if (this.running) return true;
    const [row] = await this.sql`
      SELECT (requested_at IS NOT NULL
                AND requested_at > COALESCE(last_run_started_at, '-infinity')
                AND requested_at > now() - ${SCAN_STALE}::interval)
          OR (started_at IS NOT NULL
                AND started_at > COALESCE(finished_at, '-infinity')
                AND started_at > now() - ${SCAN_STALE}::interval) AS scanning
      FROM source_scan_state`;
    return Boolean(row?.scanning);
  }

  /** Record the request (so `isScanning` sees it at once), then queue or start a scan. */
  async requestScan(): Promise<void> {
    const [request] = await this.sql`
      WITH previous AS MATERIALIZED (SELECT requested_at FROM source_scan_state FOR UPDATE)
      UPDATE source_scan_state SET requested_at = clock_timestamp()
      FROM previous
      RETURNING source_scan_state.requested_at::text AS stamp, previous.requested_at::text AS previous`;
    if (!this.enqueue) {
      void this.run().catch((err) => log.error("source scan request failed", { err: String(err) }));
      return;
    }
    try {
      await this.enqueue();
    } catch (err) {
      await this.sql`UPDATE source_scan_state SET requested_at = ${request.previous}::timestamptz
                      WHERE requested_at = ${request.stamp}::timestamptz`;
      throw err;
    }
  }

  /** Scan now (coalescing concurrent calls) and resolve when finished. */
  run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.once();
        } while (this.again);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  /** Containment roots: the configured folders themselves, never a per-source subfolder that a
   * symlink could redirect. Uploads must also live in their own `<id>/` directory. */
  rootsFor(row: Pick<SourceRow, "location" | "relative_path">): string[] {
    return [row.location === "data" ? this.config.dataDir : this.config.uploadsDir];
  }

  /** How a worker opens this source: its format by name and, for CSV, the saved settings. */
  openingOf(row: SourceRow): Pick<WorkerRequest, "path" | "roots" | "format" | "settings"> {
    const format = formatOfName(row.relative_path) ?? undefined;
    return {
      path: this.pathOf(row),
      roots: this.rootsFor(row),
      ...(format ? { format } : {}),
      ...(format === "csv" ? { settings: csvSettingsOf(row) } : {}),
    };
  }

  pathOf(row: Pick<SourceRow, "location" | "relative_path">): string {
    return join(
      row.location === "data" ? this.config.dataDir : this.config.uploadsDir,
      row.relative_path,
    );
  }

  private async once(): Promise<void> {
    const release = await tryAdvisoryLock(this.sql, LOCKS.sourcesScan);
    if (!release) return; // another instance is scanning
    try {
      const [{ started }] = await this.sql`
        UPDATE source_scan_state SET started_at = clock_timestamp() RETURNING started_at AS started`;
      try {
        await this.reconcile();
        await this.checkStructures();
        await this.introspectPending();
      } finally {
        await this.sql`UPDATE source_scan_state
                       SET finished_at = clock_timestamp(), last_run_started_at = ${started}`;
      }
    } finally {
      await release();
    }
  }

  private async reconcile(): Promise<void> {
    const sql = this.sql;
    const found = new Map(discover(this.config.dataDir).map((c) => [c.relativePath, c]));
    const rows: (SourceRow & { evidence_current: boolean })[] = await sql`
      SELECT s.*, COALESCE(((c.stats #>> '{}')::jsonb)->>'evidenceVersion' = ${String(CATALOG_EVIDENCE_VERSION)}, false) AS evidence_current
      FROM sources s LEFT JOIN source_catalogs c ON c.source_id = s.id`;
    const known = new Set(rows.filter((r) => r.location === "data").map((r) => r.relative_path));
    for (const c of found.values()) {
      if (known.has(c.relativePath)) continue;
      await sql`INSERT INTO sources (location, relative_path, name, size_bytes, mtime_ms, last_scanned_at)
                VALUES ('data', ${c.relativePath}, ${basename(c.relativePath)}, ${c.sizeBytes}, ${c.mtimeMs}, now())
                ON CONFLICT (location, relative_path) DO NOTHING`;
    }
    for (const r of rows) {
      let present: { size: number; mtime: number } | null = null;
      if (r.location === "data") {
        const c = found.get(r.relative_path);
        if (c) present = { size: c.sizeBytes, mtime: c.mtimeMs };
      } else {
        const path = this.pathOf(r);
        try {
          const st = statSync(path);
          const format = formatOfName(path);
          if (
            st.isFile() &&
            isContained(path, this.rootsFor(r)) &&
            format !== null &&
            fileFormat(path, path) === format
          )
            present = { size: st.size, mtime: Math.floor(st.mtimeMs) };
        } catch {
          present = null;
        }
      }
      // Publish readiness changes under the same lock used by model saves.
      await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${LOCKS.source}, hashtext(${r.id}))`;
        if (!present) {
          await tx`UPDATE sources SET status = 'missing', last_scanned_at = now(),
                    updated_at = CASE WHEN status <> 'missing' THEN now() ELSE updated_at END
                    WHERE id = ${r.id}`;
          return;
        }
        const changed =
          Number(r.size_bytes) !== present.size || Number(r.mtime_ms) !== present.mtime;
        const next =
          r.status === "missing" ||
          r.status === "error" ||
          (r.status === "ready" && !r.evidence_current)
            ? "pending"
            : r.status;
        // A changed file keeps answering queries while its structure is the same.
        const refresh = r.status === "ready" && next === "ready" && changed;
        await tx`UPDATE sources SET status = ${next}, size_bytes = ${present.size}, mtime_ms = ${present.mtime},
                  needs_refresh = needs_refresh OR ${refresh}, last_scanned_at = now(),
                  updated_at = CASE WHEN status::text <> ${next} THEN now() ELSE updated_at END
                  WHERE id = ${r.id} AND status = ${r.status}`;
      });
    }
  }

  /** Block the changed sources whose structure differs or can't be read, before any slow work. */
  private async checkStructures(): Promise<void> {
    const rows: { id: string }[] = await this.sql`
      SELECT id FROM sources WHERE status = 'ready' AND needs_refresh ORDER BY created_at, id`;
    for (const { id } of rows) await this.checkStructure(id);
  }

  private async checkStructure(id: string): Promise<void> {
    const sql = this.sql;
    const release = await holdSourceLock(sql, id);
    try {
      const [row]: SourceRow[] = await sql`
        SELECT * FROM sources WHERE id = ${id} AND status = 'ready' AND needs_refresh`;
      if (!row) return;
      try {
        const catalog = await runCatalogWorker<Catalog>(
          { op: "structure", ...this.openingOf(row) },
          Math.min(STRUCTURE_TIMEOUT_MS, this.opts.introspectTimeoutMs ?? INTROSPECT_TIMEOUT_MS),
        );
        if (fingerprint(catalog) === row.fingerprint) return;
      } catch (err) {
        // The introspection that follows decides between ready and error.
        log.warn("source structure check failed", {
          source: row.relative_path,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      await sql`UPDATE sources SET status = 'pending', updated_at = now()
                WHERE id = ${id} AND status = 'ready' AND needs_refresh`;
    } finally {
      await release();
    }
  }

  private async introspectPending(): Promise<void> {
    const tried = new Set<string>();
    for (;;) {
      const rows: { id: string; csv_settings_version: number }[] = await this.sql`
        SELECT id, csv_settings_version FROM sources WHERE status = 'pending' OR (status = 'ready' AND needs_refresh)
        ORDER BY status = 'pending' DESC, created_at, id`;
      const next = rows.find((r) => !tried.has(r.id));
      if (!next) return;
      tried.add(next.id);
      try {
        await this.introspectOne(next.id);
      } catch (err) {
        // One source must not keep the others from being read, or stay ready without a refresh.
        const message = err instanceof Error ? err.message : String(err);
        log.error("source introspection failed", { source: next.id, error: message });
        await this.sql`UPDATE sources SET status = 'error', error = ${message}, updated_at = now()
                       WHERE id = ${next.id} AND status IN ('pending', 'ready')
                         AND csv_settings_version = ${next.csv_settings_version}`;
      }
    }
  }

  async introspectOne(id: string): Promise<void> {
    const sql = this.sql;
    const release = await holdSourceLock(sql, id);
    try {
      const [row]: SourceRow[] = await sql`SELECT * FROM sources WHERE id = ${id}`;
      if (!row || (row.status !== "pending" && !(row.status === "ready" && row.needs_refresh)))
        return;
      const started = performance.now();
      let result: IntrospectResult;
      try {
        result = await runCatalogWorker<IntrospectResult>(
          { op: "introspect", ...this.openingOf(row) },
          this.opts.introspectTimeoutMs ?? INTROSPECT_TIMEOUT_MS,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log.warn("source introspection failed", { source: row.relative_path, error: message });
        // Not when the CSV settings changed meanwhile: the read they asked for is still to come.
        await sql`UPDATE sources SET status = 'error', error = ${message}, updated_at = now()
                  WHERE id = ${id} AND csv_settings_version = ${row.csv_settings_version}`;
        return;
      }
      const fp = fingerprint(result.catalog);
      const published = await sql.begin(async (tx) => {
        const [current] = await tx`
          SELECT csv_settings_version FROM sources WHERE id = ${id} FOR UPDATE`;
        if (!current || current.csv_settings_version !== row.csv_settings_version) return false;
        const dialect = result.csvDialect ?? null;
        await tx`INSERT INTO source_catalogs (source_id, catalog, stats, csv_dialect, updated_at)
                 VALUES (${id}, ${result.catalog}::jsonb, ${result.stats}::jsonb, ${dialect}::jsonb, now())
                 ON CONFLICT (source_id) DO UPDATE SET catalog = EXCLUDED.catalog, stats = EXCLUDED.stats,
                   csv_dialect = EXCLUDED.csv_dialect, updated_at = now()`;
        await tx`UPDATE sources SET status = 'ready', needs_refresh = false, error = NULL, fingerprint = ${fp},
                 table_count = ${result.catalog.tables.length}, introspected_at = now(), updated_at = now()
                 WHERE id = ${id}`;
        return true;
      });
      if (!published) {
        log.info("source introspection discarded: CSV settings changed", {
          source: row.relative_path,
        });
        return;
      }
      log.info("source introspected", {
        source: row.relative_path,
        tables: result.catalog.tables.length,
        ms: Math.round(performance.now() - started),
      });
    } finally {
      await release();
    }
  }
}

/** Remove abandoned partial uploads (older than an hour, so in-flight ones elsewhere survive). */
export function sweepIncoming(uploadsDir: string, maxAgeMs = INCOMING_MAX_AGE_MS): number {
  const dir = join(uploadsDir, ".incoming");
  let removed = 0;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    const p = join(dir, name);
    try {
      if (Date.now() - statSync(p).mtimeMs > maxAgeMs) {
        unlinkSync(p);
        removed++;
      }
    } catch {
      // already gone
    }
  }
  return removed;
}
