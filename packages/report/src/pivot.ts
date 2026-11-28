import type { CrosstabBlock, QueryResult, ResultValue } from "@quackui/shared";

export const MAX_CROSSTAB_COLUMNS = 200;

export type Tuple = ResultValue[];

export type Grid = {
  rowKeys: Tuple[];
  colKeys: Tuple[];
  /** Row combinations before the block's max rows. */
  totalRows: number;
  /** The block's max rows left rows out. */
  rowsCut: boolean;
  /** Column combinations before the cap. */
  totalColumns: number;
  columnsTruncated: boolean;
  /** A result was cut by the server's row cap. */
  incomplete: boolean;
  /** Measure value; undefined when the combination has no row. */
  cell(row: number, col: number, measure: number): ResultValue | undefined;
  rowTotal?: (row: number, measure: number) => ResultValue | undefined;
  colTotal?: (col: number, measure: number) => ResultValue | undefined;
  grand?: (measure: number) => ResultValue | undefined;
};

const key = (t: Tuple) => JSON.stringify(t);

const rank = (v: ResultValue) => (v === null ? 1 : 0);

/** Ascending order for result values: numbers numerically, nulls last. */
export function compareValues(a: ResultValue, b: ResultValue): number {
  if (a === null || b === null) return rank(a) - rank(b);
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

export function compareTuples(a: Tuple, b: Tuple): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const c = compareValues(a[i] ?? null, b[i] ?? null);
    if (c) return c;
  }
  return 0;
}

function indexer(result: QueryResult) {
  const pos = new Map(result.columns.map((c, i) => [c.id, i]));
  const at = (id: string) => {
    const i = pos.get(id);
    if (i === undefined) throw new Error(`result has no column ${id}`);
    return i;
  };
  return at;
}

/** Lookup of measures by a tuple of dimension values. */
function lookup(result: QueryResult, dims: string[], measures: string[]) {
  const at = indexer(result);
  const di = dims.map(at);
  const mi = measures.map(at);
  const map = new Map<string, ResultValue[]>();
  for (const row of result.rows)
    map.set(
      key(di.map((i) => row[i] ?? null)),
      mi.map((i) => row[i] ?? null),
    );
  return (t: Tuple, m: number) => map.get(key(t))?.[m];
}

export function pivot(
  block: CrosstabBlock,
  results: {
    main: QueryResult;
    rowTotals?: QueryResult;
    colTotals?: QueryResult;
    grand?: QueryResult;
  },
  /** Exports lift the display cap on column combinations. */
  opts: { maxColumns?: number } = {},
): Grid {
  const { main } = results;
  const at = indexer(main);
  const ri = block.rows.map(at);
  const ci = block.columns.map(at);
  const allRows: Tuple[] = [];
  const seenRows = new Set<string>();
  const colMap = new Map<string, Tuple>();
  for (const row of main.rows) {
    const r = ri.map((i) => row[i] ?? null);
    const rk = key(r);
    if (!seenRows.has(rk)) {
      seenRows.add(rk);
      allRows.push(r);
    }
    const c = ci.map((i) => row[i] ?? null);
    colMap.set(key(c), c);
  }
  const allCols = [...colMap.values()].sort(compareTuples);
  const colKeys = allCols.slice(0, opts.maxColumns ?? MAX_CROSSTAB_COLUMNS);
  const cells = lookup(main, [...block.rows, ...block.columns], block.measures);
  // Max rows cuts what is shown; the totals queries still cover every row.
  const rowKeys = block.limit !== undefined ? allRows.slice(0, block.limit) : allRows;
  const grid: Grid = {
    rowKeys,
    colKeys,
    totalRows: allRows.length,
    rowsCut: allRows.length > rowKeys.length,
    totalColumns: allCols.length,
    columnsTruncated: allCols.length > colKeys.length,
    incomplete: Object.values(results).some((r) => r?.truncated),
    cell: (r, c, m) => cells([...(rowKeys[r] ?? []), ...(colKeys[c] ?? [])], m),
  };
  if (results.rowTotals) {
    const f = lookup(results.rowTotals, block.rows, block.measures);
    grid.rowTotal = (r, m) => f(rowKeys[r] ?? [], m);
  }
  if (results.colTotals) {
    const f = lookup(results.colTotals, block.columns, block.measures);
    grid.colTotal = (c, m) => f(colKeys[c] ?? [], m);
  }
  if (results.grand) {
    const f = lookup(results.grand, [], block.measures);
    grid.grand = (m) => f([], m);
  }
  return grid;
}
