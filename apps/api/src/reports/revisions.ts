/** Kept report revisions: history, comparison reads and restore (report-version-history). */
import {
  type ReportDefinition,
  ReportDefinitionReadSchema,
  type ReportRevision,
  type ReportRevisionList,
  RestoreReportRevisionRequestSchema,
  unsupportedChart,
} from "@quackui/shared";
import type { SQL } from "bun";
import { requireReport } from "../access/index.ts";
import { changesOf } from "../audit/record.ts";
import { errors, type Handler, HttpError } from "../http.ts";
import { parseJson } from "../sources/repo.ts";
import { actor, checkAgainstModel, detail, nameTaken, person, pgCode, reportId } from "./routes.ts";

/**
 * Keeps the report's current state as its revision and drops revisions beyond `limit`. Called in
 * the transaction that wrote the report, after the write.
 */
export async function keepRevision(tx: SQL, id: string, limit: number) {
  const [r]: { revision: number }[] = await tx`
    INSERT INTO report_revisions (report_id, revision, name, description, definition, created_by, created_at)
    SELECT id, revision, name::text, description, definition, updated_by, updated_at
    FROM reports WHERE id = ${id}
    ON CONFLICT (report_id, revision) DO UPDATE SET name = EXCLUDED.name,
      description = EXCLUDED.description, definition = EXCLUDED.definition,
      created_by = EXCLUDED.created_by, created_at = EXCLUDED.created_at
    RETURNING revision`;
  if (!r) return;
  await tx`DELETE FROM report_revisions WHERE report_id = ${id} AND revision <= ${r.revision - limit}`;
}

/**
 * Keeps the report's current state as its revision if no snapshot of it was kept, as when a
 * version without history saved it. Called before a write replaces it.
 */
export async function keepRevisionIfMissing(tx: SQL, id: string) {
  await tx`
    INSERT INTO report_revisions (report_id, revision, name, description, definition, created_by, created_at)
    SELECT id, revision, name::text, description, definition, updated_by, updated_at
    FROM reports WHERE id = ${id}
    ON CONFLICT (report_id, revision) DO NOTHING`;
}

function revisionParam(params: Record<string, string>): number {
  const raw = params.revision ?? "";
  const n = /^[1-9]\d{0,8}$/.test(raw) ? Number(raw) : 0;
  if (!n) throw errors.notFound("Revision not found");
  return n;
}

type CurrentRow = {
  revision: number;
  name: string;
  description: string | null;
  definition: unknown;
  updated_by: string | null;
  updated_by_name: string | null;
  updated_at: Date;
};

type KeptRow = {
  revision: number;
  name: string;
  description: string | null;
  definition: unknown;
  created_by: string | null;
  created_by_name: string | null;
  created_at: Date;
};

async function current(sql: SQL, id: string): Promise<CurrentRow> {
  const [r]: CurrentRow[] = await sql`
    SELECT r.revision, r.name::text AS name, r.description, r.definition, r.updated_by,
           u.display_name AS updated_by_name, r.updated_at
    FROM reports r LEFT JOIN users u ON u.id = r.updated_by WHERE r.id = ${id}`;
  if (!r) throw errors.notFound("Report not found");
  return r;
}

const notKept = () => errors.notFound("Revision not found");

const unreadable = () =>
  new HttpError(
    409,
    "unreadable_revision",
    "This revision was saved by a version of QuackUI that this one can't read whole",
  );

/** A stored definition read as the report would be; 409 when this version can't read it. */
function readable(stored: unknown): ReportDefinition {
  const parsed = ReportDefinitionReadSchema.safeParse(stored);
  if (!parsed.success) throw unreadable();
  return parsed.data;
}

/** Legacy keys reading upgrades away on purpose. */
const LEGACY_BLOCK_KEYS = new Set(["width"]);

/**
 * Keys of the stored definition, or of its blocks, that reading dropped: settings from a newer
 * version, which a restore would lose.
 */
export function droppedKeys(stored: unknown, parsed: ReportDefinition): string[] {
  const record = (v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  const top = record(stored);
  if (!top) return [];
  const read = parsed as unknown as Record<string, unknown>;
  const out = Object.keys(top).filter((k) => !(k in read));
  const blocks = new Map(parsed.blocks.map((b) => [b.id, b as unknown as Record<string, unknown>]));
  for (const raw of Array.isArray(top.blocks) ? top.blocks : []) {
    const block = record(raw);
    const kept = block && typeof block.id === "string" ? blocks.get(block.id) : undefined;
    if (!block || !kept) continue;
    for (const k of Object.keys(block))
      if (!(k in kept) && !LEGACY_BLOCK_KEYS.has(k)) out.push(`blocks.${block.id}.${k}`);
  }
  return out;
}

export function revisionRoutes(handler: Handler) {
  return {
    "/api/reports/:id/revisions": {
      GET: handler({ access: "editor" }, async (ctx): Promise<ReportRevisionList> => {
        const id = reportId(ctx.params);
        const { sql, config } = ctx.deps;
        await requireReport(sql, actor(ctx), id, "edit");
        // One statement, one snapshot. The current revision always comes from the report, even
        // when no snapshot of it was kept.
        const rows: (Omit<KeptRow, "description" | "definition"> & { current: boolean })[] =
          await sql`
          WITH cur AS (SELECT revision, name::text AS name, updated_by, updated_at
                       FROM reports WHERE id = ${id})
          SELECT c.revision, c.name, c.updated_by AS created_by, u.display_name AS created_by_name,
                 c.updated_at AS created_at, true AS current
          FROM cur c LEFT JOIN users u ON u.id = c.updated_by
          UNION ALL
          SELECT k.revision, k.name, k.created_by, u.display_name, k.created_at, false
          FROM report_revisions k JOIN cur c ON k.revision < c.revision
          LEFT JOIN users u ON u.id = k.created_by
          WHERE k.report_id = ${id}
          ORDER BY revision DESC`;
        if (!rows.length) throw errors.notFound("Report not found");
        return {
          revisions: rows.map((k) => ({
            revision: k.revision,
            name: k.name,
            createdBy: person(k.created_by, k.created_by_name),
            createdAt: k.created_at.toISOString(),
            current: k.current,
          })),
          limit: config.reportRevisions,
        };
      }),
    },

    "/api/reports/:id/revisions/:revision": {
      GET: handler({ access: "editor" }, async (ctx): Promise<{ revision: ReportRevision }> => {
        const id = reportId(ctx.params);
        const n = revisionParam(ctx.params);
        const { sql } = ctx.deps;
        await requireReport(sql, actor(ctx), id, "edit");
        const now = await current(sql, id);
        let row: KeptRow | undefined;
        if (n === now.revision) {
          row = {
            ...now,
            created_by: now.updated_by,
            created_by_name: now.updated_by_name,
            created_at: now.updated_at,
          };
        } else if (n < now.revision) {
          [row] = await sql`
            SELECT k.revision, k.name, k.description, k.definition, k.created_by,
                   u.display_name AS created_by_name, k.created_at
            FROM report_revisions k LEFT JOIN users u ON u.id = k.created_by
            WHERE k.report_id = ${id} AND k.revision = ${n}`;
        }
        if (!row) throw notKept();
        return {
          revision: {
            revision: row.revision,
            name: row.name,
            description: row.description,
            // Read as the report itself is: legacy shapes upgraded, unknown charts marked.
            definition: readable(parseJson(row.definition)),
            createdBy: person(row.created_by, row.created_by_name),
            createdAt: row.created_at.toISOString(),
            current: row.revision === now.revision,
          },
        };
      }),
    },

    "/api/reports/:id/revisions/:revision/restore": {
      POST: handler(
        { access: "editor", body: RestoreReportRevisionRequestSchema },
        async (ctx, body) => {
          const id = reportId(ctx.params);
          const n = revisionParam(ctx.params);
          const { sql, config } = ctx.deps;
          const a = actor(ctx);
          await requireReport(sql, a, id, "edit");
          try {
            await sql.begin(async (tx) => {
              const [r]: {
                model_id: string;
                revision: number;
                definition: unknown;
                name: string;
              }[] = await tx`
                SELECT model_id, revision, definition, name::text AS name
                FROM reports WHERE id = ${id} FOR UPDATE`;
              if (!r) throw errors.notFound("Report not found");
              // Again under the row lock, so a move or revoke that committed first wins.
              await requireReport(tx, a, id, "edit");
              if (r.revision !== body.baseRevision) {
                throw new HttpError(
                  409,
                  "stale_revision",
                  `This report was changed by someone else (now at revision ${r.revision}); reload it and try again`,
                  { revision: r.revision },
                );
              }
              if (n === r.revision)
                throw new HttpError(409, "already_current", "That revision is the current one");
              const [old]: { name: string; description: string | null; definition: unknown }[] =
                n < r.revision
                  ? await tx`
                    SELECT name, description, definition FROM report_revisions
                    WHERE report_id = ${id} AND revision = ${n}`
                  : [];
              if (!old) throw notKept();
              const stored = parseJson<{ blocks?: unknown[] }>(old.definition);
              if (Array.isArray(stored?.blocks) && stored.blocks.some(unsupportedChart)) {
                throw new HttpError(
                  409,
                  "unsupported_chart",
                  "This revision has chart settings this version can't restore",
                );
              }
              // A revision this server can't read whole is refused, never saved partially.
              const parsed = readable(stored);
              if (droppedKeys(stored, parsed).length) throw unreadable();
              const definition: ReportDefinition = parsed;
              const previous = parseJson(r.definition);
              await checkAgainstModel(
                tx,
                r.model_id,
                definition,
                id,
                (previous ?? undefined) as Pick<ReportDefinition, "calculations"> | undefined,
                a,
              );
              await keepRevisionIfMissing(tx, id);
              await tx`
                UPDATE reports SET name = ${old.name}, description = ${old.description},
                  definition = ${JSON.stringify(definition)}::jsonb, revision = revision + 1,
                  updated_by = ${a.id}, updated_at = now()
                WHERE id = ${id}`;
              await keepRevision(tx, id, config.reportRevisions);
              const changes = changesOf({ name: r.name }, { name: old.name });
              await ctx.audit(tx, {
                action: "report.restore",
                target: { type: "report", id, name: old.name },
                details: { fromRevision: n, revision: r.revision + 1, ...(changes && { changes }) },
              });
            });
          } catch (err) {
            if (pgCode(err) === "23505") throw nameTaken();
            throw err;
          }
          return detail(sql, a, id);
        },
      ),
    },
  };
}
