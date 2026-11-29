/**
 * Column access (add-column-level-security): what a user may read of protected source columns,
 * and the rules models and groups keep with them.
 */
import { visibleModel } from "@quackui/query";
import {
  type Catalog,
  type CatalogStats,
  type ColumnPreviewResponse,
  type ColumnSecurityResponse,
  type ModelDefinition,
  type PutColumnSecurityRequest,
  type ReportDefinition,
  type ReportProblem,
  type SourceColumn,
  type SourceDetailResponse,
  tableKey,
} from "@quackui/shared";
import type { SQL } from "bun";
import { type AuditFn, changesOf } from "../audit/record.ts";
import { errors, HttpError } from "../http.ts";
import { catalogOf, parseJson, type SourceWithCatalogRow } from "../sources/repo.ts";
import { type Actor, isAdmin, loadActor, userGroups } from "./index.ts";
import { lockRowSecurity } from "./rowsecurity.ts";

/** A protected column with a user's level on it: null is hidden. */
export type LevelRow = {
  source_id: string;
  schema_name: string;
  table_name: string;
  column_name: string;
  level: "full" | "masked" | null;
};

/** A query of the protected columns of some sources, with the user's level on each. */
export const levelsQuery = (
  sql: SQL,
  userId: string,
  sourceIds: ReturnType<typeof userGroups>,
) => sql`
  SELECT p.source_id, p.schema_name, p.table_name, p.column_name,
    (SELECT CASE WHEN bool_or(g.level = 'full') THEN 'full' WHEN count(*) > 0 THEN 'masked' END
     FROM column_grants g
     WHERE (g.source_id, g.schema_name, g.table_name, g.column_name)
         = (p.source_id, p.schema_name, p.table_name, p.column_name)
       AND g.group_id IN (${userGroups(sql, userId)})) AS level
  FROM column_protections p WHERE p.source_id IN (${sourceIds})`;

const sourceColumn = (r: Omit<LevelRow, "level" | "source_id">): SourceColumn => ({
  schema: r.schema_name,
  table: r.table_name,
  column: r.column_name,
});

/** The protected columns of one source a user doesn't have in full. */
export async function sourceColumnAccess(
  sql: SQL,
  user: Actor,
  sourceId: string,
): Promise<{ hidden: SourceColumn[]; masked: SourceColumn[] }> {
  if (isAdmin(user)) return { hidden: [], masked: [] };
  const rows: LevelRow[] = await levelsQuery(sql, user.id, sql`SELECT ${sourceId}::uuid`);
  return {
    hidden: rows.filter((r) => r.level === null).map(sourceColumn),
    masked: rows.filter((r) => r.level === "masked").map(sourceColumn),
  };
}

const hasColumn = (catalog: Catalog | null, c: SourceColumn) =>
  !!catalog?.tables
    .find((t) => t.schema === c.schema && t.name === c.table)
    ?.columns.some((x) => x.name === c.column);

type Protection = Omit<LevelRow, "level">;

const protectionsOf = (sql: SQL, sourceId: string): Promise<Protection[]> => sql`
  SELECT source_id, schema_name, table_name, column_name FROM column_protections
  WHERE source_id = ${sourceId} ORDER BY schema_name, table_name, column_name`;

async function sourceRow(sql: SQL, id: string) {
  const [row]: (SourceWithCatalogRow & { column_policy_revision: number })[] = await sql`
    SELECT s.*, c.catalog, c.stats FROM sources s
    LEFT JOIN source_catalogs c ON c.source_id = s.id WHERE s.id = ${id}`;
  if (!row) throw errors.notFound("Source not found");
  return row;
}

export async function columnSecurityOf(
  sql: SQL,
  sourceId: string,
): Promise<ColumnSecurityResponse> {
  const row = await sourceRow(sql, sourceId);
  const { catalog } = catalogOf(row);
  const protections = await protectionsOf(sql, sourceId);
  const grants: (Protection & {
    group_id: string;
    group_name: string;
    level: "full" | "masked";
  })[] = await sql`
      SELECT c.*, g.name::text AS group_name FROM column_grants c JOIN groups g ON g.id = c.group_id
      WHERE c.source_id = ${sourceId} ORDER BY g.builtin DESC, g.name`;
  const readers: { name: string; schema_name: string; table_name: string }[] = protections.length
    ? await sql`
      SELECT DISTINCT m.name::text AS name, t->'ref'->>'schema' AS schema_name,
        t->'ref'->>'table' AS table_name
      FROM models m
      JOIN model_versions v ON v.model_id = m.id AND v.version = m.current_version
      CROSS JOIN LATERAL jsonb_array_elements(((v.definition #>> '{}')::jsonb)->'tables') t
      JOIN model_version_sources b ON b.model_id = m.id AND b.version = m.current_version
        AND b.alias = t->'ref'->>'alias'
      WHERE b.source_id = ${sourceId} AND t->>'role' <> 'ignored' ORDER BY 1`
    : [];
  const same = (a: Protection, b: Protection) =>
    a.schema_name === b.schema_name &&
    a.table_name === b.table_name &&
    a.column_name === b.column_name;
  return {
    sourceId: row.id,
    sourceName: row.name,
    policyRevision: row.column_policy_revision,
    protections: protections.map((p) => ({
      ...sourceColumn(p),
      grants: grants
        .filter((g) => same(g, p))
        .map((g) => ({ groupId: g.group_id, groupName: g.group_name, level: g.level })),
      missing: !hasColumn(catalog, sourceColumn(p)),
      models: readers
        .filter((r) => r.schema_name === p.schema_name && r.table_name === p.table_name)
        .map((r) => r.name),
    })),
  };
}

const bump = (tx: SQL, sourceId: string) => tx`
  UPDATE sources SET column_policy_revision = column_policy_revision + 1 WHERE id = ${sourceId}`;

/** Protects a column, replaces its grants, or (with null grants) removes its protection. */
export async function putColumnSecurity(
  sql: SQL,
  sourceId: string,
  body: PutColumnSecurityRequest,
  userId: string | null,
  audit: AuditFn,
) {
  const { schema, table, column } = body;
  await sql.begin(async (tx) => {
    await lockRowSecurity(tx);
    // Holds the row, so the catalog read next is the one models are checked against.
    const [held]: { revision: number }[] = await tx`
      SELECT column_policy_revision AS revision FROM sources WHERE id = ${sourceId} FOR UPDATE`;
    if (!held) throw errors.notFound("Source not found");
    if (body.expectedRevision !== undefined && body.expectedRevision !== held.revision)
      throw new HttpError(
        409,
        "stale_revision",
        "Column security of this source was changed by someone else; reload it and try again",
        { revision: held.revision },
      );
    const { catalog } = catalogOf(await sourceRow(tx, sourceId));
    const where = tx`source_id = ${sourceId} AND schema_name = ${schema}
      AND table_name = ${table} AND column_name = ${column}`;
    const [existing] = await tx`SELECT 1 FROM column_protections WHERE ${where}`;
    const grantsNow = async () => {
      const rows: { name: string; level: string }[] = await tx`
        SELECT g.name::text AS name, c.level FROM column_grants c JOIN groups g ON g.id = c.group_id
        WHERE ${where} ORDER BY g.name, g.id`;
      return rows.map((r) => ({ group: r.name, level: r.level }));
    };
    const was = existing ? await grantsNow() : null;
    const record = async () => {
      const [source]: { name: string }[] =
        await tx`SELECT name FROM sources WHERE id = ${sourceId}`;
      await audit(tx, {
        action: "source.column_security",
        target: { type: "source", id: sourceId, name: source?.name },
        details: {
          column: `${tableKey(schema, table)}.${column}`,
          changes: {
            ...changesOf({ protected: was !== null }, { protected: body.grants !== null }),
            grants: { from: was, to: body.grants === null ? null : await grantsNow() },
          },
        },
      });
    };
    if (body.grants === null) {
      if (!existing) return;
      await tx`DELETE FROM column_protections WHERE ${where}`;
      await bump(tx, sourceId);
      await record();
      return;
    }
    if (!existing && !hasColumn(catalog, body))
      throw new HttpError(
        400,
        "unknown_column",
        `The source has no column "${column}" in ${tableKey(schema, table)}`,
      );
    const grants = body.grants.map((g) => ({ ...g, groupId: g.groupId.toLowerCase() }));
    if (grants.length) {
      const found = await tx`SELECT id FROM groups WHERE id IN ${tx(grants.map((g) => g.groupId))}`;
      if (found.length !== grants.length) throw errors.notFound("Group not found");
    }
    const before: { group_id: string; level: string }[] =
      await tx`SELECT group_id, level FROM column_grants WHERE ${where}`;
    const flat = (g: [string, string][]) => JSON.stringify(g.sort(([a], [b]) => (a < b ? -1 : 1)));
    if (
      existing &&
      flat(before.map((g) => [g.group_id, g.level])) ===
        flat(grants.map((g) => [g.groupId, g.level]))
    )
      return;
    await tx`
      INSERT INTO column_protections (source_id, schema_name, table_name, column_name, updated_by)
      VALUES (${sourceId}, ${schema}, ${table}, ${column}, ${userId})
      ON CONFLICT (source_id, schema_name, table_name, column_name)
      DO UPDATE SET updated_by = EXCLUDED.updated_by, updated_at = now()`;
    await tx`DELETE FROM column_grants WHERE ${where}`;
    for (const g of grants)
      await tx`
        INSERT INTO column_grants (source_id, schema_name, table_name, column_name, group_id, level)
        VALUES (${sourceId}, ${schema}, ${table}, ${column}, ${g.groupId}, ${g.level})`;
    await bump(tx, sourceId);
    await record();
  });
}

/** Before a group goes, with its grants: that changes the policy of their sources. */
export async function bumpColumnPoliciesOf(tx: SQL, groupId: string) {
  await tx`
    UPDATE sources SET column_policy_revision = column_policy_revision + 1
    WHERE id IN (SELECT source_id FROM column_grants WHERE group_id = ${groupId})`;
}

export async function previewColumns(
  sql: SQL,
  sourceId: string,
  userId: string,
): Promise<ColumnPreviewResponse> {
  const user = await loadActor(sql, userId);
  if (!user) throw errors.notFound("User not found");
  await sourceRow(sql, sourceId);
  return { userId, ...(await sourceColumnAccess(sql, user, sourceId)) };
}

/**
 * Before a model is saved over sources: a protection whose column is gone may have been renamed
 * away, so the save waits until an admin replaces or removes it. Holds the row security lock.
 */
export async function guardColumns(tx: SQL, catalogs: { sourceId: string; catalog: Catalog }[]) {
  const missing: (SourceColumn & { sourceId: string })[] = [];
  for (const { sourceId, catalog } of catalogs)
    for (const p of await protectionsOf(tx, sourceId))
      if (!hasColumn(catalog, sourceColumn(p))) missing.push({ sourceId, ...sourceColumn(p) });
  if (!missing.length) return;
  const names = missing.map((c) => `${tableKey(c.schema, c.table)}.${c.column}`).join(", ");
  throw new HttpError(
    409,
    "column_protection_conflict",
    `Column security protects ${names}, which the source no longer has. If it was renamed, protect the new column; then remove the old protection`,
    { columns: missing },
  );
}

/**
 * Whether what users may read of a model's data differs: row security is on, or a field of any
 * version reads a protected column.
 */
export async function dataRestricted(sql: SQL, modelId: string): Promise<boolean> {
  const [r]: { restricted: boolean }[] = await sql`
    SELECT EXISTS (SELECT 1 FROM model_row_security WHERE model_id = ${modelId} AND enabled)
      OR EXISTS (
        SELECT 1 FROM model_version_sources s
        JOIN column_protections p ON p.source_id = s.source_id
        JOIN model_versions v ON v.model_id = s.model_id AND v.version = s.version
        CROSS JOIN LATERAL jsonb_array_elements(
          (((v.definition #>> '{}')::jsonb)->'dimensions') ||
          (((v.definition #>> '{}')::jsonb)->'measures')) f
        WHERE s.model_id = ${modelId}
          AND f->'table'->>'alias' = s.alias AND f->'table'->>'schema' = p.schema_name
          AND f->'table'->>'table' = p.table_name AND f->>'column' = p.column_name
      ) AS restricted`;
  return r?.restricted ?? true;
}

/** A source's catalog and statistics as a non-admin may see them. */
export async function withheldColumns(
  sql: SQL,
  user: Actor,
  sourceId: string,
  catalog: NonNullable<SourceDetailResponse["catalog"]>,
  stats: CatalogStats | null,
): Promise<Pick<SourceDetailResponse, "catalog" | "stats">> {
  if (isAdmin(user)) return { catalog, stats };
  // One statement: what is protected and what the user has of it can't come from two policies.
  const levels: LevelRow[] = await levelsQuery(sql, user.id, sql`SELECT ${sourceId}::uuid`);
  const protections = levels.map(sourceColumn);
  const hidden = levels.filter((l) => l.level === null).map(sourceColumn);
  const masked = levels.filter((l) => l.level === "masked").map(sourceColumn);
  // A protected column may be there under another name: no statistics until an admin says.
  const stale = protections.some((c) => !hasColumn(catalog as Catalog, c));
  if (!hidden.length && !masked.length && !stale) return { catalog, stats };
  const key = (t: string, c: string) => JSON.stringify([t, c]);
  const keysOf = (cols: SourceColumn[]) =>
    new Set(cols.map((c) => key(tableKey(c.schema, c.table), c.column)));
  const gone = keysOf(hidden);
  const limited = keysOf([...hidden, ...masked]);
  return {
    catalog: {
      tables: catalog.tables.map((t) => {
        const k = tableKey(t.schema, t.name);
        const ok = (c: string) => !gone.has(key(k, c));
        const { rowCount, ...rest } = t;
        return {
          ...rest,
          ...(stale || rowCount === undefined ? {} : { rowCount }),
          columns: t.columns.filter((c) => ok(c.name)),
          primaryKey: t.primaryKey?.every(ok) ? t.primaryKey : null,
          uniqueKeys: t.uniqueKeys.filter((u) => u.every(ok)),
          foreignKeys: t.foreignKeys.filter(
            (f) =>
              f.columns.every(ok) &&
              f.refColumns.every((c) => !gone.has(key(tableKey(f.refSchema, f.refTable), c))),
          ),
        };
      }),
    },
    stats: stats && {
      ...stats,
      columns: stale
        ? {}
        : Object.fromEntries(
            Object.entries(stats.columns).map(([t, cols]) => [
              t,
              Object.fromEntries(Object.entries(cols).filter(([c]) => !limited.has(key(t, c)))),
            ]),
          ),
      dependencies: stale
        ? []
        : stats.dependencies.filter((d) =>
            [d.child, d.parent, ...d.qualifiers].every((c) => !limited.has(key(d.table, c))),
          ),
    },
  };
}

/** What people write in a report, which never refers to a field. */
const TEXT_KEYS = new Set(["title", "label", "markdown", "alt", "name", "values", "description"]);

/** Every other string in a report: field ids and formulas wherever it keeps them. */
function strings(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (typeof value === "string") into.add(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, into);
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) if (!TEXT_KEYS.has(k)) strings(v, into);
  return into;
}

/** The fields hidden from a user that a report names, in blocks, filters, sections or formulas. */
function hiddenUses(def: unknown, hidden: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  const all = [...strings(def)];
  for (const id of hidden) {
    // Formulas bracket ids, doubling `]`; `<id>~<aggregation>` names an aggregation.
    const bracket = `[${id.replaceAll("]", "]]")}`;
    if (
      all.some(
        (s) =>
          s === id ||
          s.startsWith(`${id}~`) ||
          s.includes(`${bracket}]`) ||
          s.includes(`${bracket}~`),
      )
    )
      out.add(id);
  }
  return out;
}

/** Hidden fields a report newly uses, as the problems unknown fields get. */
export function hiddenFieldProblems(
  def: ReportDefinition,
  previous: unknown,
  full: ModelDefinition,
  columns: Parameters<typeof visibleModel>[1],
): ReportProblem[] {
  const { hidden } = visibleModel(full, columns);
  if (!hidden.size) return [];
  const before = hiddenUses(parseJson(previous), hidden);
  return [...hiddenUses(def, hidden)]
    .filter((id) => !before.has(id))
    .map((id) => ({ code: "unknown_field", message: `"${id}" isn't in the model`, itemId: id }));
}
