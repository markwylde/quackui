/**
 * Row security administration (add-row-level-security): rules and settings, rule validity on
 * model save (D9) and overlaps between secured and unsecured models (D11).
 */
import { joinTree } from "@quackui/query";
import {
  type AcknowledgeOverlap,
  type ModelDefinition,
  type Overlap,
  type RowRule,
  type RowRuleCondition,
  type RowWarning,
  refKey,
  rowValueFits,
} from "@quackui/shared";
import type { SQL } from "bun";
import { LOCKS } from "../db.ts";
import { HttpError } from "../http.ts";
import { attributesById } from "./attributes.ts";
import { conditionsOf, rowSettings } from "./rows.ts";

type RuleRow = {
  group_id: string;
  group_name: string;
  unrestricted: boolean;
  conditions: unknown;
};

/** Serialise enable, grant and model save so overlap checks can't race (D11). */
export const lockRowSecurity = (tx: SQL) => tx`SELECT pg_advisory_xact_lock(${LOCKS.rowSecurity})`;

/** Make sure the settings row exists, then bump the policy revision: every change does. */
export async function bumpRevision(tx: SQL, modelId: string, userId: string | null) {
  await tx`
    INSERT INTO model_row_security (model_id, policy_revision, updated_by)
    VALUES (${modelId}, 1, ${userId})
    ON CONFLICT (model_id) DO UPDATE SET policy_revision = model_row_security.policy_revision + 1,
      updated_by = EXCLUDED.updated_by, updated_at = now()`;
}

export async function rulesOf(sql: SQL, modelId: string): Promise<RuleRow[]> {
  return sql`
    SELECT r.group_id, g.name::text AS group_name, r.unrestricted, r.conditions
    FROM model_row_rules r JOIN groups g ON g.id = r.group_id
    WHERE r.model_id = ${modelId} ORDER BY g.builtin DESC, g.name`;
}

const sameBinding = (def: ModelDefinition, c: RowRuleCondition) => {
  const d = def.dimensions.find((x) => x.id === c.dimension);
  if (!d) return "missing" as const;
  return refKey(d.table) === refKey(c.table) && d.column === c.column && d.kind === c.kind
    ? ("same" as const)
    : ("changed" as const);
};

export function ruleDto(def: ModelDefinition, r: RuleRow): RowRule {
  const conditions = conditionsOf(r.conditions);
  return {
    groupId: r.group_id,
    groupName: r.group_name,
    unrestricted: r.unrestricted,
    conditions,
    invalidDimensions: conditions
      .filter((c) => sameBinding(def, c) !== "same")
      .map((c) => c.dimension),
  };
}

/** Facts that can't reach a rule's dimension: their queries are refused for that rule's users. */
export function rowWarnings(def: ModelDefinition, rules: RuleRow[]): RowWarning[] {
  const facts = def.tables.filter((t) => t.role === "fact");
  const dims = new Map(def.dimensions.map((d) => [d.id, d]));
  const out: RowWarning[] = [];
  for (const r of rules) {
    for (const c of conditionsOf(r.conditions)) {
      const d = dims.get(c.dimension);
      if (!d) continue;
      for (const f of facts) {
        if (!joinTree(def, f.ref).refs.has(refKey(d.table)))
          out.push({ groupId: r.group_id, dimension: c.dimension, factTable: f.label });
      }
    }
  }
  return out;
}

/** A rule whose conditions now read other columns, for audit details. */
export type Rebound = {
  group: string;
  dimensions: { dimension: string; from: string; to: string }[];
};

const bindingText = (b: Pick<RowRuleCondition, "table" | "column" | "kind">) =>
  `${refKey(b.table)}.${b.column} (${b.kind})`;

/**
 * Before saving a new version: a removed rule dimension refuses (409 `row_rule_conflict`), as
 * does a changed binding unless confirmed. Confirmed rebinds update the rules and bump the
 * revision and are returned.
 */
export async function guardRules(
  tx: SQL,
  modelId: string,
  next: ModelDefinition,
  confirm: string[],
  userId: string | null,
): Promise<Rebound[]> {
  const rules = await rulesOf(tx, modelId);
  const removed = new Map<string, Set<string>>();
  const changed = new Map<string, Set<string>>();
  for (const r of rules) {
    for (const c of conditionsOf(r.conditions)) {
      const state = sameBinding(next, c);
      if (state === "same") continue;
      const into = state === "missing" ? removed : changed;
      if (state === "changed" && confirm.includes(c.dimension)) continue;
      into.set(c.dimension, (into.get(c.dimension) ?? new Set()).add(r.group_name));
    }
  }
  const list = (m: Map<string, Set<string>>) =>
    [...m].map(([dimension, groups]) => ({ dimension, groups: [...groups].sort() }));
  if (removed.size || changed.size) {
    const groups = [...new Set([...removed.values(), ...changed.values()].flatMap((g) => [...g]))];
    throw new HttpError(
      409,
      "row_rule_conflict",
      removed.size
        ? `Row rules of ${groups.sort().join(", ")} use a dimension this version removes`
        : `Row rules of ${groups.sort().join(", ")} use a dimension whose column changed; confirm they apply to the new column`,
      { removed: list(removed), changed: list(changed) },
    );
  }
  // A rebind to another kind keeps the values or attribute, so they must fit the new kind.
  const attributes = await attributesById(tx);
  for (const r of rules)
    for (const c of conditionsOf(r.conditions)) {
      const d = next.dimensions.find((x) => x.id === c.dimension);
      if ("attribute" in c) {
        const a = attributes.get(c.attribute);
        if (d && a?.kind !== d.kind)
          throw new HttpError(
            409,
            "row_rule_conflict",
            `The row rule of ${r.group_name} uses the attribute "${a?.name ?? c.attribute}", which isn't a ${d.kind} like "${d.label}"; change the rule first`,
            {
              removed: [],
              changed: [],
              kind: [{ dimension: c.dimension, groups: [r.group_name] }],
            },
          );
        continue;
      }
      const wrong = d && c.values.find((v) => !rowValueFits(d.kind, v));
      if (d && wrong !== undefined)
        throw new HttpError(
          409,
          "row_rule_conflict",
          `The row rule of ${r.group_name} allows ${JSON.stringify(wrong)}, which isn't a ${d.kind} value for "${d.label}"; change the rule first`,
          { removed: [], changed: [], kind: [{ dimension: c.dimension, groups: [r.group_name] }] },
        );
    }
  const rebound: Rebound[] = [];
  for (const r of rules) {
    const conds = conditionsOf(r.conditions);
    const dimensions: Rebound["dimensions"] = [];
    const updated = conds.map((c) => {
      if (sameBinding(next, c) !== "changed") return c;
      const d = next.dimensions.find((x) => x.id === c.dimension);
      if (!d) return c;
      dimensions.push({ dimension: c.dimension, from: bindingText(c), to: bindingText(d) });
      return { ...c, table: d.table, column: d.column, kind: d.kind };
    });
    if (dimensions.length) {
      rebound.push({ group: r.group_name, dimensions });
      await tx`UPDATE model_row_rules SET conditions = ${JSON.stringify(updated)}::jsonb,
        updated_by = ${userId}, updated_at = now()
        WHERE model_id = ${modelId} AND group_id = ${r.group_id}`;
    }
  }
  if (rebound.length) await bumpRevision(tx, modelId, userId);
  return rebound;
}

/** On model save: open tables the new version no longer has as dimensions drop out (D5). */
export async function pruneOpenTables(
  tx: SQL,
  modelId: string,
  next: ModelDefinition,
  userId: string | null,
): Promise<{ from: string[]; to: string[] } | null> {
  const before = await rowSettings(tx, modelId);
  const dims = new Set(next.tables.filter((t) => t.role === "dimension").map((t) => refKey(t.ref)));
  const kept = before.openTables.filter((k) => dims.has(k));
  if (kept.length === before.openTables.length) return null;
  await bumpRevision(tx, modelId, userId);
  await tx`UPDATE model_row_security SET open_tables = ${JSON.stringify(kept)}::jsonb
    WHERE model_id = ${modelId}`;
  return { from: before.openTables, to: kept };
}

type OverlapRow = {
  secured_id: string;
  secured_name: string;
  other_id: string;
  other_name: string;
  source_id: string;
  source_name: string;
  schema_name: string;
  table_name: string;
  by_name: string | null;
  at: Date | null;
};

/**
 * Overlaps involving a model, as one side or the other: a table (source, schema, name) of a
 * secured model's current version that an unsecured model's current version also reads, when
 * some group can use that unsecured model. Ignored tables don't count.
 */
export async function overlapsOf(sql: SQL, modelId: string): Promise<Overlap[]> {
  const rows: OverlapRow[] = await sql`
    WITH tabs AS (
      SELECT DISTINCT m.id AS model_id, m.name::text AS model_name, s.source_id,
        t->'ref'->>'schema' AS schema_name, t->'ref'->>'table' AS table_name
      FROM models m
      JOIN model_versions v ON v.model_id = m.id AND v.version = m.current_version
      CROSS JOIN LATERAL jsonb_array_elements(((v.definition #>> '{}')::jsonb)->'tables') t
      JOIN model_version_sources s ON s.model_id = m.id AND s.version = m.current_version
        AND s.alias = t->'ref'->>'alias'
      WHERE t->>'role' <> 'ignored'
    ), secured AS (
      SELECT model_id FROM model_row_security WHERE enabled
    ), open_models AS (
      SELECT DISTINCT model_id FROM model_grants WHERE model_id NOT IN (SELECT model_id FROM secured)
    )
    SELECT a.model_id AS secured_id, a.model_name AS secured_name, b.model_id AS other_id,
      b.model_name AS other_name, a.source_id, src.name::text AS source_name, a.schema_name,
      a.table_name, u.display_name AS by_name, k.at
    FROM tabs a
    JOIN tabs b ON b.source_id = a.source_id AND b.schema_name = a.schema_name
      AND b.table_name = a.table_name AND b.model_id <> a.model_id
    JOIN sources src ON src.id = a.source_id
    LEFT JOIN model_overlap_acks k ON k.secured_model_id = a.model_id
      AND k.other_model_id = b.model_id AND k.source_id = a.source_id
      AND k.schema_name = a.schema_name AND k.table_name = a.table_name
    LEFT JOIN users u ON u.id = k.by_user
    WHERE a.model_id IN (SELECT model_id FROM secured)
      AND b.model_id IN (SELECT model_id FROM open_models)
      AND (a.model_id = ${modelId} OR b.model_id = ${modelId})
    ORDER BY a.model_name, b.model_name, src.name, a.schema_name, a.table_name`;
  return rows.map((r) => ({
    securedModelId: r.secured_id,
    securedModelName: r.secured_name,
    otherModelId: r.other_id,
    otherModelName: r.other_name,
    sourceId: r.source_id,
    sourceName: r.source_name,
    schema: r.schema_name,
    table: r.table_name,
    acknowledgedBy: r.at ? r.by_name : null,
    acknowledgedAt: r.at ? r.at.toISOString() : null,
  }));
}

const overlapKey = (o: {
  securedModelId: string;
  otherModelId: string;
  sourceId: string;
  schema: string;
  table: string;
}) =>
  JSON.stringify([
    o.securedModelId.toLowerCase(),
    o.otherModelId.toLowerCase(),
    o.sourceId.toLowerCase(),
    o.schema,
    o.table,
  ]);

/**
 * After applying a change inside `tx` (holding `lockRowSecurity`): refuse with 409
 * `row_security_overlap` while any overlap involving the model is unacknowledged and not in
 * `ack`; otherwise record the acknowledgements sent and return them.
 */
export async function guardOverlaps(
  tx: SQL,
  modelId: string,
  ack: AcknowledgeOverlap | undefined,
  userId: string | null,
): Promise<Overlap[]> {
  const pending = (await overlapsOf(tx, modelId)).filter((o) => !o.acknowledgedAt);
  if (!pending.length) return [];
  const sent = new Set((ack ?? []).map(overlapKey));
  const missing = pending.filter((o) => !sent.has(overlapKey(o)));
  if (missing.length)
    throw new HttpError(
      409,
      "row_security_overlap",
      "Another model that groups can use reads the same tables; acknowledge the overlap to continue",
      { overlaps: pending },
    );
  for (const o of pending)
    await tx`
      INSERT INTO model_overlap_acks (secured_model_id, other_model_id, source_id, schema_name,
        table_name, by_user)
      VALUES (${o.securedModelId}, ${o.otherModelId}, ${o.sourceId}, ${o.schema}, ${o.table}, ${userId})
      ON CONFLICT DO NOTHING`;
  return pending;
}

/** Audit details of the overlaps a save acknowledged: the other model and the shared table. */
export const overlapDetails = (modelId: string, acked: Overlap[]) =>
  acked.length
    ? {
        acknowledgedOverlaps: acked.map((o) => ({
          model: o.securedModelId === modelId ? o.otherModelName : o.securedModelName,
          table: `${o.sourceName}.${o.schema}.${o.table}`,
        })),
      }
    : {};
