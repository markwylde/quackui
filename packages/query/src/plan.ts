/** Multi-pass planning: which table each pass starts from and which joins it needs. */
import type { SourceCatalogs } from "@quackui/catalog/validate";
import {
  type Dimension,
  type Join,
  type Measure,
  type ModelDefinition,
  type Problem,
  refKey,
  type TableRef,
} from "@quackui/shared";
import { type NormalisedSpec, type Resolved, resolve } from "./spec.ts";

/** A join tree rooted at one table: BFS order, with the join used to reach each table. */
export type Tree = { order: string[]; via: Map<string, Join>; refs: Map<string, TableRef> };

export type Pass = {
  root: TableRef;
  /** Tables to join, in an order where each one's parent comes first (root excluded). */
  joins: Join[];
  /** Measures in this pass with their index in the query. */
  measures: { index: number; measure: Measure }[];
  /** Set for latest-period passes of semi-additive measures. */
  latestOver?: Dimension;
  /** Tree of the pass root, for table aliases. */
  tableKeys: string[];
};

export type Plan = {
  spec: NormalisedSpec;
  resolved: Resolved;
  passes: Pass[];
  dimensionsOnly: boolean;
  catalogs: SourceCatalogs;
};

export function joinTree(def: ModelDefinition, root: TableRef): Tree {
  const out = new Map<string, Join[]>();
  for (const j of def.joins) {
    const k = refKey(j.from.table);
    out.set(k, [...(out.get(k) ?? []), j]);
  }
  const rootKey = refKey(root);
  const tree: Tree = { order: [rootKey], via: new Map(), refs: new Map([[rootKey, root]]) };
  for (let i = 0; i < tree.order.length; i++) {
    const k = tree.order[i] as string;
    for (const j of out.get(k) ?? []) {
      const to = refKey(j.to.table);
      if (tree.refs.has(to)) continue; // validation forbids cycles and second paths
      tree.refs.set(to, j.to.table);
      tree.via.set(to, j);
      tree.order.push(to);
    }
  }
  return tree;
}

/** Joins needed to reach `targets`, in tree order; null when a target isn't in the tree. */
export function joinsFor(tree: Tree, targets: string[]): Join[] | null {
  const needed = new Set<string>();
  for (const t of targets) {
    if (!tree.refs.has(t)) return null;
    let k = t;
    while (tree.via.has(k)) {
      needed.add(k);
      k = refKey((tree.via.get(k) as Join).from.table);
    }
  }
  return tree.order.filter((k) => needed.has(k)).map((k) => tree.via.get(k) as Join);
}

const formatOr = (items: string[]) =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;

/** Fact-level count_distinct measures over a join to `m.table` that can also reach `targetTableKey`. */
function suggestCountMeasures(def: ModelDefinition, m: Measure, targetTableKey: string): Measure[] {
  if (m.aggregation !== "count" && m.aggregation !== "count_distinct") return [];
  const mTableKey = refKey(m.table);
  return def.measures.filter((cand) => {
    if (cand.aggregation !== "count_distinct" || !cand.column) return false;
    const cTableKey = refKey(cand.table);
    if (cTableKey === mTableKey) return false;
    const linksToM = def.joins.some(
      (j) =>
        refKey(j.from.table) === cTableKey &&
        refKey(j.to.table) === mTableKey &&
        j.from.columns.length === 1 &&
        j.from.columns[0] === cand.column,
    );
    return linksToM && joinTree(def, cand.table).refs.has(targetTableKey);
  });
}

const tableKeysOf = (root: TableRef, joins: Join[]) => [
  refKey(root),
  ...joins.map((j) => refKey(j.to.table)),
];

/** Pick the same source for a detail view and a distinct reduction of its rows. */
function detailRoot(def: ModelDefinition, targets: string[], treeFor: (root: TableRef) => Tree) {
  const tables = def.tables.filter((t) => t.role !== "ignored");
  const candidates: { root: TableRef; joins: Join[]; role: string }[] = [];
  for (const t of tables) {
    const joins = joinsFor(treeFor(t.ref), targets);
    if (joins) candidates.push({ root: t.ref, joins, role: t.role });
  }
  candidates.sort(
    (a, b) =>
      // The one table holding everything, then dimension tables, then fewest joins, then name.
      (a.joins.length === 0 ? 0 : 1) - (b.joins.length === 0 ? 0 : 1) ||
      (a.role === "dimension" ? 0 : 1) - (b.role === "dimension" ? 0 : 1) ||
      a.joins.length - b.joins.length ||
      (refKey(a.root) < refKey(b.root) ? -1 : refKey(a.root) > refKey(b.root) ? 1 : 0),
  );
  return candidates[0];
}

export function plan(
  def: ModelDefinition,
  catalogs: SourceCatalogs,
  spec: NormalisedSpec,
): { plan: Plan } | { problems: Problem[] } {
  const { resolved, problems } = resolve(def, catalogs, spec);
  if (problems.length) return { problems };
  const add = (code: string, message: string, itemId?: string) =>
    problems.push(itemId ? { code, message, itemId } : { code, message });

  const filterDims = resolved.dimFilters.map((f) => f.dim);
  const baseDims = [...resolved.dims, ...filterDims];
  const groupingTables = [...new Set(baseDims.map((d) => refKey(d.table)))];
  const passes: Pass[] = [];
  const trees = new Map<string, Tree>();
  const treeFor = (root: TableRef) => {
    const key = refKey(root);
    let tree = trees.get(key);
    if (!tree) {
      tree = joinTree(def, root);
      trees.set(key, tree);
    }
    return tree;
  };

  if (resolved.measures.length === 0) {
    const best = detailRoot(def, groupingTables, treeFor);
    if (!best) {
      const [first, ...rest] = baseDims;
      const other = rest.find((d) => refKey(d.table) !== refKey(first?.table as TableRef));
      add(
        "incompatible",
        `"${first?.label}" and "${other?.label ?? "the other fields"}" aren't connected by any join`,
        other?.id ?? first?.id,
      );
      return { problems };
    }
    passes.push({
      root: best.root,
      joins: best.joins,
      measures: [],
      tableKeys: tableKeysOf(best.root, best.joins),
    });
    return { plan: { spec, resolved, passes, dimensionsOnly: true, catalogs } };
  }

  // Group measures into passes: plain per root table, latest-period per (root, over).
  const requested = new Set(resolved.dims.map((d) => d.id));
  const dimById = new Map(def.dimensions.map((d) => [d.id, d]));
  const byKey = new Map<string, Pass>();
  spec.measures.forEach((id, index) => {
    const measure = resolved.measures.find((m) => m.id === id) as Measure;
    const over =
      measure.additivity.kind === "semi_additive" && !requested.has(measure.additivity.over)
        ? dimById.get(measure.additivity.over)
        : undefined;
    let root = measure.table;
    if (measure.aggregation === "count_distinct" && resolved.dimensionMeasureIds.has(id)) {
      const tree = treeFor(root);
      if (groupingTables.some((key) => !tree.refs.has(key))) {
        root = detailRoot(def, [...groupingTables, refKey(measure.table)], treeFor)?.root ?? root;
      }
    }
    const key = JSON.stringify([refKey(root), over?.id ?? null]);
    let pass = byKey.get(key);
    if (!pass) {
      pass = { root, joins: [], measures: [], tableKeys: [] };
      if (over) pass.latestOver = over;
      byKey.set(key, pass);
      passes.push(pass);
    }
    pass.measures.push({ index, measure });
  });

  for (const pass of passes) {
    const tree = treeFor(pass.root);
    const needed = pass.latestOver ? [...baseDims, pass.latestOver] : baseDims;
    for (const d of needed) {
      if (!tree.refs.has(refKey(d.table))) {
        const m = (pass.measures[0] as { measure: Measure }).measure;
        const alts = suggestCountMeasures(def, m, refKey(d.table));
        const hint = alts.length ? `. Try ${formatOr(alts.map((a) => `"${a.label}"`))}` : "";
        add(
          "incompatible",
          `"${d.label}" can't be combined with "${m.label}": no join leads from ${m.table.table} to ${d.table.table}${hint}`,
          d.id,
        );
      }
    }
    const joins = joinsFor(tree, [
      ...new Set([
        ...needed.map((d) => refKey(d.table)),
        ...pass.measures.map(({ measure }) => refKey(measure.table)),
      ]),
    ]);
    if (joins) {
      pass.joins = joins;
      pass.tableKeys = tableKeysOf(pass.root, joins);
    }
  }
  if (problems.length) return { problems };
  return { plan: { spec, resolved, passes, dimensionsOnly: false, catalogs } };
}
