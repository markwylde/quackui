import { type Aggregate, type ModelDefinition, refKey, type TableRef } from "@quackui/shared";
import type { BadgeTone } from "@/components/ui/badge";

/** Tables reachable from `root` over the model's many-to-one joins, as the compiler walks them. */
export function reachableTables(def: ModelDefinition, root: TableRef): Set<string> {
  const start = refKey(root);
  const seen = new Set([start]);
  const queue = [start];
  for (let k = queue.shift(); k !== undefined; k = queue.shift())
    for (const j of def.joins) {
      const to = refKey(j.to.table);
      if (refKey(j.from.table) === k && !seen.has(to)) {
        seen.add(to);
        queue.push(to);
      }
    }
  return seen;
}

/** The fact tables an aggregate can summarise. */
export const factTables = (def: ModelDefinition) => def.tables.filter((t) => t.role === "fact");

/**
 * What an aggregate of `table` may keep: the model's dimensions on tables its joins reach (not
 * calculations), grouped by table, and the measures aggregated from that table.
 */
export function aggregateChoices(def: ModelDefinition, table: TableRef) {
  const reach = reachableTables(def, table);
  const labelOf = new Map(def.tables.map((t) => [refKey(t.ref), t.label]));
  const groups = new Map<string, { table: string; dimensions: { id: string; label: string }[] }>();
  for (const d of def.dimensions) {
    const key = refKey(d.table);
    if (!reach.has(key)) continue;
    const g = groups.get(key) ?? { table: labelOf.get(key) ?? d.table.table, dimensions: [] };
    g.dimensions.push({ id: d.id, label: d.label });
    groups.set(key, g);
  }
  const root = refKey(table);
  return {
    // The fact table's own dimensions first.
    grain: [...groups.entries()]
      .sort(([a], [b]) => (a === root ? -1 : b === root ? 1 : 0))
      .map(([, g]) => g),
    measures: def.measures
      .filter((m) => refKey(m.table) === root)
      .map((m) => ({ id: m.id, label: m.label })),
  };
}

export const STATUS_TONE: Record<Aggregate["status"], BadgeTone> = {
  ready: "green",
  building: "blue",
  stale: "amber",
  failed: "red",
  invalid: "red",
  disabled: "neutral",
};

export const STATUS_LABEL: Record<Aggregate["status"], string> = {
  ready: "Ready",
  building: "Building",
  stale: "Out of date",
  failed: "Failed",
  invalid: "Invalid",
  disabled: "Disabled",
};

/** "40,000 of 12,000,000 rows (0.33%)": how much smaller the aggregate is than its fact. */
export function reduction(rows: number, factRows: number | null): string {
  const n = rows.toLocaleString("en");
  if (factRows === null || factRows <= 0) return `${n} rows`;
  const pct = (rows / factRows) * 100;
  const shown = pct >= 10 ? pct.toFixed(0) : pct >= 0.1 ? pct.toFixed(1) : "<0.1";
  return `${n} of ${factRows.toLocaleString("en")} rows (${shown}%)`;
}
