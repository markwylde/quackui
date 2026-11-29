/**
 * Row access (add-row-level-security D7): the only functions other code uses to learn which rows
 * of a model a user sees, and whether they may read a run's data.
 */
import { canonicalColumnAccess, canonicalRowFilter } from "@quackui/query";
import {
  ALL_COLUMNS,
  ATTRIBUTE_MAX_VALUES,
  type AttributeKind,
  attributeValueFits,
  type ColumnAccess,
  type ColumnRef,
  type FilterValue,
  type ModelDefinition,
  type RowCondition,
  type RowFilter,
  type RowRuleCondition,
  type RowScope,
  refKey,
  tableKey,
} from "@quackui/shared";
import type { SQL } from "bun";
import { parseJson } from "../sources/repo.ts";
import { type LevelRow, levelsQuery } from "./columns.ts";
import { type Actor, isAdmin, loadActor, reportLevel, VIEW } from "./index.ts";

export type RowAccess = {
  /** Row security is on for the model, however many rules it has. */
  restricted: boolean;
  scope: RowScope;
  /** Canonical (D6): it feeds the compiler, the cache key and the access key. */
  filter: RowFilter;
  /** The columns of this version the user doesn't have in full (canonical). */
  columns: ColumnAccess;
  accessKey: string;
  /** Ids of attributes without usable values that make a rule of the user not apply. */
  missingAttributes: string[];
};

/** The model version a filter and key are computed against: its definition and bindings. */
export type ModelSnapshot = {
  definition: ModelDefinition;
  bindings: { alias: string; source_id: string }[];
};

export type RowSecuritySettings = { enabled: boolean; openTables: string[]; revision: number };

type RuleRow = { group_id: string; unrestricted: boolean; conditions: unknown };

const sha256 = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
const sorted = <T>(items: T[]) =>
  items
    .map((i) => [JSON.stringify(i), i] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, i]) => i);

export async function rowSettings(sql: SQL, modelId: string): Promise<RowSecuritySettings> {
  const [s]: { enabled: boolean; open_tables: unknown; policy_revision: number }[] = await sql`
    SELECT enabled, open_tables, policy_revision FROM model_row_security WHERE model_id = ${modelId}`;
  return {
    enabled: s?.enabled ?? false,
    openTables: (parseJson<string[]>(s?.open_tables) ?? []) as string[],
    revision: s?.policy_revision ?? 0,
  };
}

export const conditionsOf = (raw: unknown) =>
  (parseJson<RowRuleCondition[]>(raw) ?? []) as RowRuleCondition[];

/** A user's values of an attribute, as read from the database. */
type AttributeRow = { id: string; kind: AttributeKind; vals: unknown };

/**
 * A rule's conditions with the user's attribute values in place. A condition on an attribute the
 * user has no usable values of matches no row, so the whole rule gives them none: null.
 */
function resolveRule(
  conditions: RowRuleCondition[],
  attributes: ReadonlyMap<string, AttributeRow>,
  missing: Set<string>,
): RowCondition[] | null {
  const out: RowCondition[] = [];
  let usable = true;
  for (const c of conditions) {
    if (!("attribute" in c)) {
      out.push(c);
      continue;
    }
    const { attribute, ...bound } = c;
    const id = attribute.toLowerCase();
    const row = attributes.get(id);
    const values = parseJson<unknown[]>(row?.vals);
    const kind = row?.kind;
    if (
      kind === undefined ||
      kind !== c.kind ||
      !Array.isArray(values) ||
      !values.length ||
      values.length > ATTRIBUTE_MAX_VALUES ||
      !values.every((v) => attributeValueFits(kind, v))
    ) {
      missing.add(id);
      usable = false;
      continue;
    }
    out.push({ ...bound, values: values as FilterValue[] });
  }
  return usable ? out : null;
}

/** The key every user holds while a model's row security has never been changed. */
export const unsecuredKey = (modelId: string) => sha256(JSON.stringify(["unsecured", modelId]));

/**
 * What decides which rows an identical filter selects: source bindings, non-ignored tables with
 * roles, all joins and the bindings of every dimension a rule uses. Data and statistics are not
 * part of it.
 */
function securityIdentity(snapshot: ModelSnapshot, rules: RuleRow[]) {
  const def = snapshot.definition;
  const ruleDims = new Set(
    rules.flatMap((r) => conditionsOf(r.conditions).map((c) => c.dimension)),
  );
  const dims = new Map(def.dimensions.map((d) => [d.id, d]));
  return {
    bindings: sorted(snapshot.bindings.map((b) => [b.alias, b.source_id])),
    tables: sorted(
      def.tables.filter((t) => t.role !== "ignored").map((t) => [refKey(t.ref), t.role]),
    ),
    joins: sorted(
      def.joins.map((j) => [
        refKey(j.from.table),
        j.from.columns,
        refKey(j.to.table),
        j.to.columns,
      ]),
    ),
    ruleDimensions: sorted(
      [...ruleDims].map((id) => {
        const d = dims.get(id);
        return d ? [id, refKey(d.table), d.column, d.kind] : [id, null];
      }),
    ),
  };
}

/**
 * Column access in a version's aliases, for the compiler, and by source, for the access key. A
 * source bound under two aliases is limited under both.
 */
function columnAccessOf(user: Actor, levels: LevelRow[], bindings: ModelSnapshot["bindings"]) {
  if (isAdmin(user)) return { columns: ALL_COLUMNS, withheld: [] };
  const limited = levels.filter((l) => l.level !== "full");
  const refs = (level: LevelRow["level"]): ColumnRef[] =>
    limited
      .filter((l) => l.level === level)
      .flatMap((l) =>
        bindings
          .filter((b) => b.source_id.toLowerCase() === l.source_id.toLowerCase())
          .map((b) => ({
            alias: b.alias,
            schema: l.schema_name,
            table: l.table_name,
            column: l.column_name,
          })),
      );
  return {
    columns: canonicalColumnAccess({ hidden: refs(null), masked: refs("masked") }),
    withheld: sorted(
      limited.map((l) => [l.source_id, l.schema_name, l.table_name, l.column_name, l.level]),
    ),
  };
}

/** Row access of a user against one model snapshot; throws when the user is unknown. */
export async function rowAccessFor(
  sql: SQL,
  user: Actor,
  modelId: string,
  snapshot: ModelSnapshot,
): Promise<RowAccess> {
  // Runs may hold data of a source the model no longer has, so every version's sources count.
  const everBound = sql`SELECT source_id FROM model_version_sources WHERE model_id = ${modelId}`;
  // Settings, rules, attributes and memberships come from one statement, so one snapshot: a rule change and
  // a membership change between separate reads can't combine into a scope the user never held.
  const [row]: {
    settings: unknown;
    rules: unknown;
    groups: unknown;
    levels: unknown;
    revisions: unknown;
    attributes: unknown;
  }[] = await sql`
    SELECT
      (SELECT json_build_object('enabled', s.enabled, 'open_tables', s.open_tables,
         'policy_revision', s.policy_revision)
       FROM model_row_security s WHERE s.model_id = ${modelId}) AS settings,
      (SELECT coalesce(json_agg(json_build_object('group_id', r.group_id,
         'unrestricted', r.unrestricted, 'conditions', r.conditions)), '[]'::json)
       FROM model_row_rules r WHERE r.model_id = ${modelId}) AS rules,
      (SELECT coalesce(json_agg(g.id), '[]'::json) FROM (
         SELECT id FROM groups WHERE builtin
         UNION SELECT group_id FROM group_members WHERE user_id = ${user.id}) g) AS groups,
      (SELECT coalesce(json_agg(l), '[]'::json) FROM (${levelsQuery(sql, user.id, everBound)}) l)
        AS levels,
      (SELECT coalesce(json_agg(json_build_array(s.id, s.column_policy_revision) ORDER BY s.id),
         '[]'::json)
       FROM sources s WHERE s.column_policy_revision > 0 AND s.id IN (${everBound})) AS revisions,
      (SELECT coalesce(json_agg(json_build_object('id', a.id, 'kind', a.kind, 'vals', v.vals)),
         '[]'::json)
       FROM user_attribute_values v JOIN user_attributes a ON a.id = v.attribute_id
       -- Values must come from the attribute's present source.
       WHERE v.user_id = ${user.id} AND (a.claim IS NULL) = (v.issuer IS NULL)) AS attributes`;
  const raw = parseJson<{ enabled: boolean; open_tables: unknown; policy_revision: number }>(
    row?.settings,
  );
  const settings: RowSecuritySettings = {
    enabled: raw?.enabled ?? false,
    openTables: (parseJson<string[]>(raw?.open_tables) ?? []) as string[],
    revision: raw?.policy_revision ?? 0,
  };
  const rules = (parseJson<RuleRow[]>(row?.rules) ?? []) as RuleRow[];
  let filter: RowFilter = { kind: "unrestricted" };
  const missing = new Set<string>();
  if (settings.enabled && !isAdmin(user)) {
    const groups = new Set(
      ((parseJson<string[]>(row?.groups) ?? []) as string[]).map((g) => g.toLowerCase()),
    );
    const mine = rules.filter((r) => groups.has(String(r.group_id).toLowerCase()));
    if (!mine.some((r) => r.unrestricted)) {
      const attributes = new Map(
        ((parseJson<AttributeRow[]>(row?.attributes) ?? []) as AttributeRow[]).map((a) => [
          String(a.id).toLowerCase(),
          a,
        ]),
      );
      filter = canonicalRowFilter({
        kind: "anyOf",
        rules: mine
          .map((r) => resolveRule(conditionsOf(r.conditions), attributes, missing))
          .filter((c): c is RowCondition[] => !!c?.length),
        openTables: settings.openTables,
      });
    }
  }
  const scope: RowScope =
    filter.kind === "unrestricted" ? "unrestricted" : filter.kind === "none" ? "none" : "limited";
  const { columns, withheld } = columnAccessOf(
    user,
    (parseJson<LevelRow[]>(row?.levels) ?? []) as LevelRow[],
    snapshot.bindings,
  );
  const revisions = (parseJson<[string, number][]>(row?.revisions) ?? []) as [string, number][];
  const rowKey =
    settings.revision === 0
      ? unsecuredKey(modelId)
      : sha256(
          JSON.stringify([modelId, filter, settings.revision, securityIdentity(snapshot, rules)]),
        );
  const accessKey = revisions.length
    ? sha256(JSON.stringify(["columns", rowKey, withheld, revisions]))
    : rowKey;
  return {
    restricted: settings.enabled,
    scope,
    filter,
    columns,
    accessKey,
    missingAttributes: [...missing],
  };
}

/** The snapshot of a model version (default: current); null when it doesn't exist. */
export async function modelSnapshot(
  sql: SQL,
  modelId: string,
  version?: number,
): Promise<(ModelSnapshot & { version: number }) | null> {
  const [v]: { version: number; definition: unknown }[] =
    version === undefined
      ? await sql`SELECT v.version, v.definition FROM models m
          JOIN model_versions v ON v.model_id = m.id AND v.version = m.current_version
          WHERE m.id = ${modelId}`
      : await sql`SELECT version, definition FROM model_versions
          WHERE model_id = ${modelId} AND version = ${version}`;
  if (!v) return null;
  const bindings: { alias: string; source_id: string }[] = await sql`
    SELECT alias, source_id FROM model_version_sources
    WHERE model_id = ${modelId} AND version = ${v.version} ORDER BY alias`;
  return {
    version: v.version,
    definition: parseJson<ModelDefinition>(v.definition) as ModelDefinition,
    bindings,
  };
}

/** `rowAccess(userId, modelId, version?)`: throws when the user or model version is unknown. */
export async function rowAccess(
  sql: SQL,
  userId: string,
  modelId: string,
  version?: number,
): Promise<RowAccess> {
  const user = await loadActor(sql, userId);
  if (!user) throw new Error("unknown user");
  const snapshot = await modelSnapshot(sql, modelId, version);
  if (!snapshot) throw new Error("unknown model version");
  return rowAccessFor(sql, user, modelId, snapshot);
}

export type RunAccessRow = {
  id: string;
  report_id: string;
  model_id: string;
  access_key: string | null;
};

/**
 * May this user read a run's data (results, row counts, SQL, parameters, block outcomes, error
 * text, the log)? Report view and model use, then admin or an equal current access key. Any
 * error denies.
 */
export async function canViewRunData(sql: SQL, user: Actor, run: RunAccessRow): Promise<boolean> {
  return runDataChecker(sql, user)(run);
}

/** `canViewRunData` for many runs of one caller, reading each model's row access once. */
export function runDataChecker(sql: SQL, user: Actor): (run: RunAccessRow) => Promise<boolean> {
  const keys = new Map<string, Promise<string>>();
  const keyOf = (modelId: string) => {
    let k = keys.get(modelId);
    if (!k) {
      k = rowAccess(sql, user.id, modelId).then((a) => a.accessKey);
      keys.set(modelId, k);
    }
    return k;
  };
  return (run) => checkRun(sql, user, run, keyOf);
}

async function checkRun(
  sql: SQL,
  user: Actor,
  run: RunAccessRow,
  keyOf: (modelId: string) => Promise<string>,
): Promise<boolean> {
  try {
    if ((await reportLevel(sql, user, run.report_id)) < VIEW) return false;
    if (isAdmin(user)) return true;
    const key = await keyOf(run.model_id);
    if (run.access_key !== null) return key === run.access_key;
    // Recorded before this change, or never started: no key.
    const [q] = await sql`SELECT 1 FROM run_queries WHERE run_id = ${run.id} LIMIT 1`;
    if (!q) return true; // never executed a query: it holds no protected data
    return key === unsecuredKey(run.model_id);
  } catch {
    return false;
  }
}

/**
 * Tables ("schema.table" keys) of a source that the current version of any row-secured model
 * reads. Their statistics are computed over all rows, so non-admins don't get them (D10).
 */
export async function securedTablesOf(sql: SQL, sourceId: string): Promise<Set<string>> {
  const rows: { schema_name: string; table_name: string }[] = await sql`
    SELECT DISTINCT t->'ref'->>'schema' AS schema_name, t->'ref'->>'table' AS table_name
    FROM model_row_security rs
    JOIN models m ON m.id = rs.model_id
    JOIN model_versions v ON v.model_id = m.id AND v.version = m.current_version
    CROSS JOIN LATERAL jsonb_array_elements(((v.definition #>> '{}')::jsonb)->'tables') t
    JOIN model_version_sources b ON b.model_id = m.id AND b.version = m.current_version
      AND b.alias = t->'ref'->>'alias'
    WHERE rs.enabled AND b.source_id = ${sourceId}`;
  return new Set(rows.map((r) => tableKey(r.schema_name, r.table_name)));
}
