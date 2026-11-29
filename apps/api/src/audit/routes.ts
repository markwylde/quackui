/** Reading, exporting and keeping the audit log (add-audit-log D10, D11). Admins only. */
import { CSV_BOM, contentDisposition, csvText } from "@quackui/export";
import {
  AUDIT_ACTIONS,
  AUDIT_EXPORT_MAX_ROWS,
  type AuditEntry,
  AuditExportRequestSchema,
  type AuditFilter,
  type AuditKind,
  AuditListQuerySchema,
  type AuditListResponse,
  type AuditSettings,
  auditKindOf,
  PutAuditSettingsRequestSchema,
  shortensRetention,
} from "@quackui/shared";
import type { SQL } from "bun";
import { type Ctx, errors, type Handler, HttpError } from "../http.ts";
import { parseJson } from "../sources/repo.ts";
import { changesOf } from "./record.ts";

const CURSOR_RE = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z)\|(\d{1,18})$/;
const EXPORT_BATCH = 2000;
const PURGE_BATCH = 10_000;

type Row = {
  id: string;
  at: Date;
  actor_kind: AuditEntry["actor"]["kind"];
  actor_id: string | null;
  actor_name: string | null;
  actor_email: string | null;
  action: string;
  outcome: AuditEntry["outcome"];
  target_type: string | null;
  target_id: string | null;
  target_name: string | null;
  ip: string | null;
  details: unknown;
  cursor: string;
};

function entryOf(r: Row): AuditEntry {
  return {
    id: r.id,
    at: r.at.toISOString(),
    actor: { kind: r.actor_kind, id: r.actor_id, name: r.actor_name, email: r.actor_email },
    action: r.action,
    outcome: r.outcome,
    target: { type: r.target_type, id: r.target_id, name: r.target_name },
    ip: r.ip,
    details: parseJson<Record<string, unknown>>(r.details) ?? {},
  };
}

/** Postgres takes fewer offsets than ISO 8601 does. */
const utc = (at: string) => new Date(at).toISOString();

const literal = (q: string) => `%${q.replace(/[\\%_]/g, "\\$&")}%`;

/** One page of entries, newest first, after the cursor. */
async function page(
  sql: SQL,
  f: AuditFilter,
  before: string | null,
  limit: number,
): Promise<Row[]> {
  const cursor = before === null ? null : CURSOR_RE.exec(before);
  if (before !== null) {
    const at = cursor ? Date.parse(cursor[1] as string) : Number.NaN;
    // A day the calendar doesn't have would roll over here and fail in Postgres.
    if (
      Number.isNaN(at) ||
      new Date(at).getUTCFullYear() < 1 ||
      new Date(at).toISOString().slice(0, 19) !== (cursor?.[1] ?? "").slice(0, 19)
    )
      throw errors.badRequest("Bad cursor");
  }
  const yes = sql`true`;
  const kinds = f.kind ? [...AUDIT_ACTIONS[f.kind as AuditKind]] : null;
  const q = f.q ? literal(f.q.replaceAll("\0", "")) : null;
  return sql`
    SELECT id::text AS id, at, actor_kind, actor_id, actor_name, actor_email, action, outcome,
      target_type, target_id, target_name, ip, details,
      to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || id AS cursor
    FROM audit_log a
    WHERE ${kinds ? sql`action IN ${sql(kinds)}` : yes}
      AND ${f.action ? sql`action = ${f.action}` : yes}
      AND ${f.outcome ? sql`outcome = ${f.outcome}` : yes}
      AND ${f.actorId ? sql`actor_id = ${f.actorId}` : yes}
      AND ${f.from ? sql`at >= ${utc(f.from)}::timestamptz` : yes}
      AND ${f.to ? sql`at < ${utc(f.to)}::timestamptz` : yes}
      AND ${
        q ? sql`(actor_name ILIKE ${q} OR actor_email ILIKE ${q} OR target_name ILIKE ${q})` : yes
      }
      AND ${
        cursor
          ? sql`(a.at, a.id) < (${cursor[1] as string}::timestamptz, ${cursor[2] as string}::bigint)`
          : yes
      }
    ORDER BY a.at DESC, a.id DESC LIMIT ${limit}`;
}

const EXPORT_HEADER = [
  "Time (UTC)",
  "Kind",
  "Action",
  "Result",
  "Actor",
  "Actor email",
  "Actor type",
  "IP address",
  "Item type",
  "Item",
  "Item id",
  "Details",
];

function csvLine(r: Row): string {
  const e = entryOf(r);
  return [
    e.at,
    auditKindOf(e.action) ?? "",
    e.action,
    e.outcome,
    e.actor.name ?? "",
    e.actor.email ?? "",
    e.actor.kind,
    e.ip ?? "",
    e.target.type ?? "",
    e.target.name ?? "",
    e.target.id ?? "",
    Object.keys(e.details).length ? JSON.stringify(e.details) : "",
  ]
    .map(csvText)
    .join(",");
}

/** The filtered entries as CSV: under an export slot, the export time limit and both size limits. */
async function exportCsv(ctx: Ctx, filter: AuditFilter): Promise<{ bytes: Buffer; rows: number }> {
  const { sql, exports, config } = ctx.deps;
  const { timeoutMs, maxBytes } = config.exports;
  const deadline = performance.now() + timeoutMs;
  const tooLarge = (what: string) =>
    new HttpError(
      413,
      "audit_export_too_large",
      `More entries match than one export can hold (${what}); narrow the filters, for example by date`,
    );
  const timedOut = () =>
    new HttpError(504, "export_timeout", "The export took too long and was stopped");
  let release: () => void;
  try {
    release = await exports.limiter.acquire(ctx.req.signal, timeoutMs);
  } catch (err) {
    if (err instanceof HttpError && err.code === "busy") {
      ctx.headers.set("retry-after", "10");
      throw new HttpError(503, "export_busy", "Too many exports are running; try again shortly");
    }
    throw err;
  }
  try {
    // One snapshot, so entries written or purged meanwhile can't shift the batches.
    return await sql.begin("ISOLATION LEVEL REPEATABLE READ READ ONLY", async (tx) => {
      const left = () => {
        if (ctx.req.signal.aborted)
          throw new HttpError(499, "cancelled", "The request was cancelled");
        const ms = Math.floor(deadline - performance.now());
        if (ms <= 0) throw timedOut();
        return ms;
      };
      const lines: string[] = [];
      const head = `${CSV_BOM}${EXPORT_HEADER.map(csvText).join(",")}`;
      let bytes = Buffer.byteLength(head) + 2;
      let before: string | null = null;
      for (;;) {
        // The time left bounds the query itself too.
        await tx.unsafe(`SET LOCAL statement_timeout = ${left()}`);
        const rows: Row[] = await page(tx, filter, before, EXPORT_BATCH);
        if (lines.length + rows.length > AUDIT_EXPORT_MAX_ROWS)
          throw tooLarge(`${AUDIT_EXPORT_MAX_ROWS.toLocaleString("en")} entries`);
        for (const r of rows) {
          const line = csvLine(r);
          bytes += Buffer.byteLength(line) + 2;
          if (bytes > maxBytes) throw tooLarge(`${Math.round(maxBytes / 1048576)} MB`);
          lines.push(line);
        }
        const last = rows.at(-1);
        if (!last || rows.length < EXPORT_BATCH) break;
        before = last.cursor;
      }
      left();
      return { bytes: Buffer.from(`${[head, ...lines].join("\r\n")}\r\n`), rows: lines.length };
    });
  } catch (err) {
    if ((err as { errno?: string }).errno === "57014") throw timedOut();
    throw err;
  } finally {
    release();
  }
}

async function settingsOf(sql: SQL): Promise<AuditSettings> {
  const [row]: { retention_days: number | null }[] = await sql`
    SELECT retention_days FROM audit_settings`;
  return { retentionDays: row?.retention_days ?? null };
}

/** Deletes entries past retention, in batches so no one transaction is long. Returns how many. */
export async function purgeAudit(sql: SQL): Promise<number> {
  let total = 0;
  for (;;) {
    const n = await sql.begin(async (tx) => {
      // Held while deleting: a change of retention waits, and a later batch sees the new value.
      const [s]: { retention_days: number | null }[] = await tx`
        SELECT retention_days FROM audit_settings FOR SHARE`;
      if (!s || s.retention_days === null) return 0;
      const gone = await tx`
        DELETE FROM audit_log WHERE id IN (
          SELECT id FROM audit_log WHERE at < now() - make_interval(days => ${s.retention_days})
          ORDER BY at, id LIMIT ${PURGE_BATCH})
        RETURNING id`;
      return gone.length;
    });
    total += n;
    if (n < PURGE_BATCH) return total;
  }
}

export function auditRoutes(handler: Handler) {
  return {
    "/api/audit": {
      GET: handler({ access: "admin" }, async (ctx): Promise<AuditListResponse> => {
        const params = Object.fromEntries(
          [...new URL(ctx.req.url).searchParams].filter(([, v]) => v !== ""),
        );
        const parsed = AuditListQuerySchema.safeParse(params);
        if (!parsed.success) throw errors.badRequest("Bad audit log filters", parsed.error.issues);
        const { before, limit, ...filter } = parsed.data;
        const rows = await page(ctx.deps.sql, filter, before ?? null, limit + 1);
        const shown = rows.slice(0, limit);
        return {
          entries: shown.map(entryOf),
          next: rows.length > limit ? (shown.at(-1)?.cursor ?? null) : null,
        };
      }),
    },

    "/api/audit/export": {
      POST: handler(
        { access: "admin", body: AuditExportRequestSchema, idleTimeout: 0 },
        async (ctx, filter) => {
          const file = await exportCsv(ctx, filter);
          // Before the file is returned: nothing leaves unrecorded.
          await ctx.audit(ctx.deps.sql, {
            action: "audit.export",
            target: { type: "audit", name: "Audit log" },
            details: { format: "csv", entries: file.rows, filters: filter },
          });
          return new Response(new Uint8Array(file.bytes), {
            headers: {
              "content-type": "text/csv; charset=utf-8",
              "content-disposition": contentDisposition(
                `Audit log ${new Date().toISOString().slice(0, 10)}.csv`,
              ),
              "content-length": String(file.bytes.byteLength),
              "cache-control": "no-store",
              "x-content-type-options": "nosniff",
            },
          });
        },
      ),
    },

    "/api/audit/settings": {
      GET: handler({ access: "admin" }, (ctx) => settingsOf(ctx.deps.sql)),
      PUT: handler({ access: "admin", body: PutAuditSettingsRequestSchema }, async (ctx, body) =>
        ctx.deps.sql.begin(async (tx) => {
          const [cur]: { retention_days: number | null }[] = await tx`
            SELECT retention_days FROM audit_settings FOR UPDATE`;
          const from = cur?.retention_days ?? null;
          if (from !== body.expected)
            throw new HttpError(
              409,
              "retention_changed",
              "Someone else changed how long entries are kept; check the current value and try again",
              { retentionDays: from },
            );
          const changes = changesOf({ retentionDays: from }, { retentionDays: body.retentionDays });
          if (changes) {
            await tx`UPDATE audit_settings SET retention_days = ${body.retentionDays}`;
            await ctx.audit(tx, {
              action: "audit.retention",
              target: { type: "audit", name: "Audit log" },
              details: {
                changes,
                shortened: shortensRetention(from, body.retentionDays),
              },
            });
          }
          return { retentionDays: body.retentionDays };
        }),
      ),
    },
  };
}
