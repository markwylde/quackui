/** Multi-pass planning: which table each pass starts from and which joins it needs. */
import type { SourceCatalogs } from "@quackui/catalog/validate";
import type { ColumnAccess, RowFilter } from "@quackui/shared";
import {
  columnRefKey,
  type Dimension,
  isValidTimeZone,
  type Join,
  type Measure,
  type ModelDefinition,
  type Problem,
  parseQueryPeriod,
  type ResolvedPeriod,
  refKey,
  resolveQueryPeriodOn,
  type TableRef,
  todayIn,
} from "@quackui/shared";
import type { AggregateCandidate } from "./aggregates.ts";
import { visibleModel } from "./columns.ts";
import { type ResolvedRowFilter, resolveRowFilter } from "./rowfilter.ts";
import {
  type NormalisedSpec,
  type QDim,
  type QMeasure,
  type Resolved,
  resolve,
  sortFilters,
} from "./spec.ts";

/** The clock and zone periods resolve against. The server supplies the instant. */
export type PeriodClock = { asOf: Date; timeZone?: string };

/** A join tree rooted at one table: BFS order, with the join used to reach each table. */
export type Tree = { order: string[]; via: Map<string, Join>; refs: Map<string, TableRef> };

export type Pass = {
  root: TableRef;
  /** Tables to join, in an order where each one's parent comes first (root excluded). */
  joins: Join[];
  /** Measures in this pass with their index among the plan's pass measures. */
  measures: { index: number; measure: QMeasure }[];
  /** Set for latest-period passes of semi-additive measures. */
  latestOver?: Dimension;
  /** Tree of the pass root, for table aliases. */
  tableKeys: string[];
  /** The aggregate table answering this pass instead of base rows (pre-aggregated-tables). */
  aggregate?: AggregateCandidate;
};

export type Plan = {
  spec: NormalisedSpec;
  resolved: Resolved;
  passes: Pass[];
  dimensionsOnly: boolean;
  catalogs: SourceCatalogs;
  /** Each `in_period` filter with the dates it was replaced by. */
  resolvedPeriods: ResolvedPeriod[];
  /** The row filter applied to every pass; `unrestricted` also for an open reference answer. */
  row: ResolvedRowFilter;
  /** Columns the caller doesn't have in full: values of rules on them aren't shown. */
  withheld: Set<string>;
  /** Detail rows: one pass without grouping, measures as row values (drill-through D1). */
  detail?: true;
};

/**
 * A query that can't apply the caller's row filter, or filters on values they may not see:
 * refused, never answered unfiltered (D4).
 */
export type Refusal = {
  code: "row_security_unreachable" | "row_security_invalid" | "column_masked";
  message: string;
};

const unreachable = (table?: string): { refusal: Refusal } => ({
  refusal: {
    code: "row_security_unreachable",
    message: table
      ? `Your data access can't be applied to ${table}, so this query is refused`
      : "Your data access can't be applied to these fields, so this query is refused",
  },
});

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

/** Replace validated `in_period` filters with `between` on dates resolved from the clock. */
function resolvePeriods(
  spec: NormalisedSpec,
  resolved: Resolved,
  clock: PeriodClock,
): { spec: NormalisedSpec; resolvedPeriods: ResolvedPeriod[] } {
  const timeZone = clock.timeZone ?? "UTC";
  const today = todayIn(clock.asOf, timeZone);
  const resolvedPeriods: ResolvedPeriod[] = [];
  const swap = new Map<NormalisedSpec["filters"][number], NormalisedSpec["filters"][number]>();
  for (const f of spec.filters) {
    if (f.op !== "in_period") continue;
    const period = parseQueryPeriod(f.values[0]);
    if (!period) continue; // resolve() refused it already
    const dates = resolveQueryPeriodOn(period, today);
    resolvedPeriods.push({ field: f.field, period: String(f.values[0]), timeZone, ...dates });
    swap.set(f, { field: f.field, op: "between", values: [dates.start, dates.end] });
  }
  if (!swap.size) return { spec, resolvedPeriods };
  for (const df of resolved.dimFilters) df.filter = swap.get(df.filter) ?? df.filter;
  const filters = sortFilters(spec.filters.map((f) => swap.get(f) ?? f));
  return { spec: { ...spec, filters }, resolvedPeriods };
}

export function plan(
  /** The whole definition; the spec only resolves against what `columns` leaves visible. */
  full: ModelDefinition,
  catalogs: SourceCatalogs,
  input: NormalisedSpec,
  clock: PeriodClock,
  rowFilter: RowFilter,
  columns: ColumnAccess,
): { plan: Plan } | { problems: Problem[] } | { refusal: Refusal } {
  if (clock.timeZone !== undefined && !isValidTimeZone(clock.timeZone))
    return {
      problems: [{ code: "time_zone", message: `"${clock.timeZone}" isn't a time zone` }],
    };
  const { definition: def, masked } = visibleModel(full, columns);
  const withheld = new Set([...columns.hidden, ...columns.masked].map(columnRefKey));
  const { resolved, problems } = resolve(def, catalogs, input, masked);
  if (problems.length) return { problems };
  if (resolved.maskedFilter !== undefined)
    return {
      refusal: {
        code: "column_masked",
        message: `"${resolved.maskedFilter}" is masked for you, so it can't be used in a filter`,
      },
    };
  const { spec, resolvedPeriods } = resolvePeriods(input, resolved, clock);
  // Validation comes first: an invalid spec is `invalid_query` whatever the caller's rules.
  // An invalid filter is refused, but only after the spec's own checks below.
  const resolvedRow = resolveRowFilter(full, rowFilter);
  const invalidRow = "invalid" in resolvedRow;
  const row = "invalid" in resolvedRow ? ({ kind: "none" } as const) : resolvedRow;
  const invalidRefusal = {
    refusal: {
      code: "row_security_invalid",
      message: "Your data access rules no longer match this model, so this query is refused",
    } as Refusal,
  };
  // `none` needs no reachability: every pass and the outer query select nothing (D3).
  const ruleTables = row.kind === "anyOf" ? row.tables : [];
  const add = (code: string, message: string, itemId?: string) =>
    problems.push(itemId ? { code, message, itemId } : { code, message });

  const filterDims = resolved.dimFilters.map((f) => f.dim);
  const baseDims = [...resolved.dims, ...filterDims];
  /** Every table a dimension reads: a calculation reads all the tables of its formula. */
  const dimTables = (d: QDim) => (d.tables ?? [d.table]).map(refKey);
  const groupingTables = [...new Set(baseDims.flatMap(dimTables))];
  const measureTables = (m: QMeasure) => (m.exprTables ?? [m.table]).map(refKey);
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

  if (spec.detail) {
    const anchorId = spec.detail.measure;
    const anchor = def.measures.find((m) => m.id === anchorId);
    if (!anchor)
      add(
        "invalid_detail",
        `"${anchorId}" can't list detail rows: pick a measure of the model`,
        anchorId,
      );
    resolved.outputs.forEach((o, k) => {
      const id = spec.measures[k] as string;
      if (o.kind === "calc")
        add(
          "not_in_detail",
          `"${o.label}" is calculated from totals, so it has no value per row`,
          id,
        );
      else if (id.includes("~"))
        add("not_in_detail", `"${id}" is an aggregation, so it has no value per row`, id);
      else {
        const m = resolved.measures[o.leaf];
        if (m && !m.column && !m.expr)
          add("not_in_detail", `"${m.label}" counts rows, so it has no value per row`, id);
      }
    });
    const measureFilter = resolved.measureFilters[0];
    if (measureFilter)
      add(
        "not_in_detail",
        "Detail rows can't be filtered on a measure",
        measureFilter.filter.field,
      );
    if (spec.partition !== undefined)
      add("not_in_detail", "Detail rows can't be split by a section", spec.partition);
    if (problems.length || !anchor) return { problems };
    const tree = treeFor(anchor.table);
    const rootLabel =
      def.tables.find((t) => refKey(t.ref) === refKey(anchor.table))?.label ?? anchor.table.table;
    // The latest-date rows a semi-additive aggregate reads, unless a filter fixes one date.
    // A masked measure's date isn't read to pick its rows, as for its aggregate.
    const overId =
      anchor.additivity.kind === "semi_additive" && !masked.has(anchor.id)
        ? anchor.additivity.over
        : undefined;
    const over =
      overId !== undefined && !spec.filters.some((f) => f.field === overId && f.op === "eq")
        ? def.dimensions.find((d) => d.id === overId)
        : undefined;
    const reach = (label: string, id: string, tables: string[]) => {
      if (tables.some((k) => !tree.refs.has(k)))
        add(
          "incompatible",
          `"${label}" can't be listed with rows of ${rootLabel}: no join leads there`,
          id,
        );
    };
    for (const d of baseDims) reach(d.label, d.id, dimTables(d));
    for (const m of resolved.measures) reach(m.label, m.id, measureTables(m));
    // Without its date, a semi-additive anchor's rows would be every snapshot.
    if (over && !tree.refs.has(refKey(over.table)))
      add(
        "incompatible",
        `"${anchor.label}" needs "${over.label}" to pick its latest rows, and no join leads there`,
        anchor.id,
      );
    if (problems.length) return { problems };
    if (invalidRow) return invalidRefusal;
    if (ruleTables.some((k) => !tree.refs.has(k))) return unreachable(rootLabel);
    const joins = joinsFor(tree, [
      ...new Set([
        ...groupingTables,
        ...resolved.measures.flatMap(measureTables),
        ...ruleTables,
        ...(over ? [refKey(over.table)] : []),
      ]),
    ]) as Join[];
    const pass: Pass = {
      root: anchor.table,
      joins,
      measures: resolved.measures.map((measure, index) => ({ index, measure })),
      tableKeys: tableKeysOf(anchor.table, joins),
    };
    if (over) pass.latestOver = over;
    return {
      plan: {
        spec,
        resolved,
        passes: [pass],
        dimensionsOnly: false,
        catalogs,
        resolvedPeriods,
        row,
        withheld,
        detail: true,
      },
    };
  }

  if (resolved.measures.length === 0) {
    // Fields no join connects are `invalid_query`, whatever the caller's rules.
    const plain = detailRoot(def, groupingTables, treeFor);
    if (!plain) {
      const [first, ...rest] = baseDims;
      const other =
        rest.find((d) => refKey(d.table) !== refKey(first?.table as TableRef)) ?? rest[0];
      add(
        "incompatible",
        `"${first?.label}" and "${other?.label ?? "the other fields"}" aren't connected by any join`,
        other?.id ?? first?.id,
      );
      return { problems };
    }
    if (invalidRow) return invalidRefusal;
    // Values on rows the caller may see: the root must also connect every rule table (D5).
    let best = detailRoot(def, [...groupingTables, ...ruleTables], treeFor);
    let planRow: typeof row = row;
    if (!best && row.kind === "anyOf") {
      // Unfiltered only when every table the executed plan reads is open reference data.
      const roles = new Map(def.tables.map((t) => [refKey(t.ref), t.role]));
      const read = tableKeysOf(plain.root, plain.joins);
      const allOpen = read.every((k) => row.openTables.has(k) && roles.get(k) === "dimension");
      if (!allOpen) return unreachable();
      best = plain;
      planRow = { kind: "unrestricted" };
    }
    if (!best) best = plain;
    passes.push({
      root: best.root,
      joins: best.joins,
      measures: [],
      tableKeys: tableKeysOf(best.root, best.joins),
    });
    return {
      plan: {
        spec,
        resolved,
        passes,
        dimensionsOnly: true,
        catalogs,
        resolvedPeriods,
        row: planRow,
        withheld,
      },
    };
  }

  // Group measures into passes: plain per root table, latest-period per (root, over).
  const requested = new Set(resolved.dims.map((d) => d.id));
  const dimById = new Map(def.dimensions.map((d) => [d.id, d]));
  const byKey = new Map<string, Pass>();
  resolved.measures.forEach((measure, index) => {
    const over =
      measure.additivity.kind === "semi_additive" && !requested.has(measure.additivity.over)
        ? dimById.get(measure.additivity.over)
        : undefined;
    let root = measure.table;
    if (measure.aggregation === "count_distinct" && resolved.dimensionMeasureIds.has(measure.id)) {
      const tree = treeFor(root);
      // Also when only a rule table is out of reach: count through a table that reaches it.
      if ([...groupingTables, ...ruleTables].some((key) => !tree.refs.has(key))) {
        root =
          detailRoot(def, [...groupingTables, ...ruleTables, ...measureTables(measure)], treeFor)
            ?.root ?? root;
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
      if (dimTables(d).some((k) => !tree.refs.has(k))) {
        const first = pass.measures[0] as { index: number; measure: QMeasure };
        const m = first.measure;
        const owner = resolved.owners.get(first.index);
        const target = dimTables(d).find((k) => !tree.refs.has(k)) as string;
        const alts = owner ? [] : suggestCountMeasures(def, m, target);
        const hint = alts.length ? `. Try ${formatOr(alts.map((a) => `"${a.label}"`))}` : "";
        const toTable =
          def.tables.find((t) => refKey(t.ref) === target)?.ref.table ?? d.table.table;
        add(
          "incompatible",
          `"${d.label}" can't be combined with "${owner ?? m.label}": no join leads from ${m.table.table} to ${toTable}${hint}`,
          d.id,
        );
      }
    }
    const joins = joinsFor(tree, [
      ...new Set([
        ...needed.flatMap(dimTables),
        ...pass.measures.flatMap(({ measure }) => measureTables(measure)),
        ...ruleTables.filter((k) => tree.refs.has(k)),
      ]),
    ]);
    if (joins) {
      pass.joins = joins;
      pass.tableKeys = tableKeysOf(pass.root, joins);
    }
  }
  if (problems.length) return { problems };
  if (invalidRow) return invalidRefusal;
  // Every pass must reach every rule table; dropping a rule would silently narrow (D4).
  for (const pass of passes) {
    const tree = treeFor(pass.root);
    if (ruleTables.some((k) => !tree.refs.has(k))) {
      const label = def.tables.find((t) => refKey(t.ref) === refKey(pass.root))?.label;
      return unreachable(label ?? pass.root.table);
    }
  }
  return {
    plan: {
      spec,
      resolved,
      passes,
      dimensionsOnly: false,
      catalogs,
      resolvedPeriods,
      row,
      withheld,
    },
  };
}
