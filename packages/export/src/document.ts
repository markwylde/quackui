import {
  blockFields,
  type CellStyle,
  crosstabFormatters,
  cutByServer,
  pivot,
  tableFormatter,
  valueLabel,
} from "@quackui/report";
import type {
  Block,
  ColumnFormat,
  CrosstabBlock,
  ExportFact,
  ExportNotice,
  QueryResult,
  ResolvedPeriodInfo,
  ResultColumn,
  ResultValue,
  RowScope,
  RunPart,
  TableBlock,
} from "@quackui/shared";
import { ExportError } from "./errors.ts";

/** One output column of an exported block. */
export type ExportColumn = {
  kind: ResultColumn["kind"];
  role: ResultColumn["role"];
  format?: ColumnFormat;
};

/** A block's data as a grid: header rows over typed data rows. */
export type ExportTable = {
  columns: ExportColumn[];
  /** One or more header rows, each as wide as `columns`. */
  header: string[][];
  rows: ResultValue[][];
  /** Leading columns that are row headers (crosstab rows); repeated when a PDF splits columns. */
  rowHeaderColumns: number;
  /** Rows at the end that are totals, not data (a crosstab's Total row). */
  footerRows?: number;
  /** A data cell's conditional formatting. Only XLSX shows it. */
  styleAt?: (row: number, column: number) => CellStyle | null;
};

export type ExportBlockStatus =
  /** Has data. */
  | "ok"
  /** Its query failed. */
  | "error"
  /** No data this version can produce: not set up, unavailable chart, waiting, invalid. */
  | "unavailable"
  /** A run didn't keep its rows. */
  | "omitted";

export type ExportBlock = {
  id: string;
  type: Block["type"];
  title: string;
  status: ExportBlockStatus;
  /** Why there is no data, for every status but ok. */
  message?: string;
  table?: ExportTable;
  /** Reasons the data is incomplete (query row cap...). Max rows is not one. */
  notices: ExportNotice[];
};

export type ExportDocument = {
  title: string;
  source: "live" | "run";
  /** When the data was produced (ISO). */
  producedAt: string;
  /** Prompt answers, filters, drill and other facts, in order. */
  facts: ExportFact[];
  periods: ResolvedPeriodInfo[];
  rowScope?: RowScope;
  blocks: ExportBlock[];
};

export type BlockResults = Partial<Record<RunPart, QueryResult>>;

/** What a builder knows about a block before shaping it. */
export type BlockInput =
  | { status: "ok"; results: BlockResults }
  | { status: Exclude<ExportBlockStatus, "ok">; message: string };

export const blockTitle = (block: Block, index: number): string =>
  block.title?.trim() ||
  `${block.type === "table" ? "Table" : block.type === "chart" ? "Chart" : "Crosstab"} ${index + 1}`;

function columnIndex(result: QueryResult) {
  const pos = new Map(result.columns.map((c, i) => [c.id, i]));
  return (id: string) => pos.get(id);
}

const queryCapNotice = (block: Block, title: string, rows: number): ExportNotice => ({
  code: "query_row_limit",
  blockId: block.id,
  message: `"${title}" reached the query row limit; only the first ${rows.toLocaleString("en-US")} rows are included`,
});

function tableData(block: TableBlock, main: QueryResult): ExportTable {
  const at = columnIndex(main);
  const cols = block.columns
    .map((c) => ({ c, i: at(c.field) }))
    .filter((x): x is { c: TableBlock["columns"][number]; i: number } => x.i !== undefined);
  const formatters = cols.map(({ c }) => tableFormatter(main, c));
  return {
    columns: cols.map(({ c, i }) => {
      const rc = main.columns[i] as ResultColumn;
      return { kind: rc.kind, role: rc.role, ...(c.format ? { format: c.format } : {}) };
    }),
    header: [cols.map(({ c, i }) => c.label?.trim() || (main.columns[i] as ResultColumn).label)],
    rows: main.rows.map((row) => cols.map(({ i }) => row[i] ?? null)),
    rowHeaderColumns: 0,
    ...(formatters.some(Boolean)
      ? {
          styleAt: (r: number, c: number) =>
            formatters[c]?.(main.rows[r]?.[cols[c]?.i ?? -1] ?? null) ?? null,
        }
      : {}),
  };
}

/** A chart's fields as a flat table, from the result itself rather than the drawn data. */
function chartData(block: Block, main: QueryResult): ExportTable {
  const at = columnIndex(main);
  const ids = [...new Set(blockFields(block))].filter((id) => at(id) !== undefined);
  const idx = ids.map((id) => at(id) as number);
  return {
    columns: idx.map((i) => {
      const rc = main.columns[i] as ResultColumn;
      return { kind: rc.kind, role: rc.role };
    }),
    header: [idx.map((i) => (main.columns[i] as ResultColumn).label)],
    rows: main.rows.map((row) => idx.map((i) => row[i] ?? null)),
    rowHeaderColumns: 0,
  };
}

/** The most cells a crosstab grid may expand to before any writer limit applies. */
export const MAX_CROSSTAB_CELLS = 5_000_000;

/** The crosstab grid with every column combination and the totals it shows. */
function crosstabData(block: CrosstabBlock, results: BlockResults): ExportTable {
  const main = results.main as QueryResult;
  const grid = pivot(block, { main, ...results }, { maxColumns: Number.POSITIVE_INFINITY });
  const cells = (grid.rowKeys.length + 1) * (grid.colKeys.length + 1) * block.measures.length;
  if (cells > MAX_CROSSTAB_CELLS)
    throw new ExportError(
      "export_too_large",
      `This crosstab would have more than ${MAX_CROSSTAB_CELLS.toLocaleString("en-US")} cells; add filters or export fewer columns`,
      { cells },
    );
  const label = (id: string) => main.columns.find((c) => c.id === id)?.label ?? id;
  const kindOf = (id: string) => main.columns.find((c) => c.id === id)?.kind ?? "text";
  const nm = block.measures.length;
  const noColumns = block.columns.length === 0;
  const showRowTotal = !!grid.rowTotal || (!!grid.grand && !noColumns);
  const hasBottom = !!grid.colTotal || !!grid.grand;
  const levels = block.columns.length;

  const rowCols: ExportColumn[] = block.rows.map((id) => ({ kind: kindOf(id), role: "dimension" }));
  const measureCol = (m: string): ExportColumn => ({ kind: kindOf(m), role: "measure" });
  const columns: ExportColumn[] = [
    ...rowCols,
    ...grid.colKeys.flatMap(() => block.measures.map(measureCol)),
    ...(showRowTotal ? block.measures.map(measureCol) : []),
  ];

  const header: string[][] = [];
  for (let level = 0; level < levels; level++) {
    header.push([
      ...block.rows.map(() => ""),
      ...grid.colKeys.flatMap((k) => block.measures.map(() => valueLabel(k[level] ?? null))),
      ...(showRowTotal ? block.measures.map(() => (level === 0 ? "Total" : "")) : []),
    ]);
  }
  header.push([
    ...block.rows.map(label),
    ...grid.colKeys.flatMap(() => block.measures.map(label)),
    ...(showRowTotal
      ? block.measures.map((m) => (levels ? `Total ${nm > 1 ? label(m) : ""}`.trim() : label(m)))
      : []),
  ]);

  const cell = (v: ResultValue | undefined): ResultValue => (v === undefined ? null : v);
  const rows: ResultValue[][] = grid.rowKeys.map((rk, ri) => [
    ...rk,
    ...grid.colKeys.flatMap((_, ci) => block.measures.map((_m, mi) => cell(grid.cell(ri, ci, mi)))),
    ...(showRowTotal ? block.measures.map((_m, mi) => cell(grid.rowTotal?.(ri, mi))) : []),
  ]);
  if (hasBottom && grid.rowKeys.length > 0) {
    rows.push([
      ...block.rows.map((_, i) => (i === 0 ? "Total" : null)),
      ...grid.colKeys.flatMap((_, ci) =>
        block.measures.map((_m, mi) =>
          cell(grid.colTotal ? grid.colTotal(ci, mi) : noColumns ? grid.grand?.(mi) : undefined),
        ),
      ),
      ...(showRowTotal ? block.measures.map((_m, mi) => cell(grid.grand?.(mi))) : []),
    ]);
  }
  const formatters = crosstabFormatters(block, main, grid);
  const styleAt = (r: number, c: number) => {
    const at = c - block.rows.length;
    if (at < 0) return null;
    const mi = at % nm;
    const ci = Math.floor(at / nm);
    const totalColumn = ci === grid.colKeys.length;
    const footer = r === grid.rowKeys.length;
    const value = footer
      ? totalColumn || (!grid.colTotal && noColumns)
        ? grid.grand?.(mi)
        : grid.colTotal?.(ci, mi)
      : totalColumn
        ? grid.rowTotal?.(r, mi)
        : grid.cell(r, ci, mi);
    return formatters[mi]?.(value, footer || totalColumn) ?? null;
  };
  return {
    columns,
    header,
    rows,
    ...(formatters.some(Boolean) ? { styleAt } : {}),
    rowHeaderColumns: block.rows.length,
    footerRows: hasBottom && grid.rowKeys.length > 0 ? 1 : 0,
  };
}

/** Shapes one block for export (design D1). */
export function buildBlock(block: Block, index: number, input: BlockInput): ExportBlock {
  const title = blockTitle(block, index);
  const base = { id: block.id, type: block.type, title };
  if (block.type === "chart" && block.unavailableChart)
    return {
      ...base,
      status: "unavailable",
      message: "This chart requires a compatible version of QuackUI.",
      notices: [],
    };
  if (input.status !== "ok")
    return { ...base, status: input.status, message: input.message, notices: [] };
  const main = input.results.main;
  if (!main)
    return { ...base, status: "unavailable", message: "This block has no data", notices: [] };
  const table =
    block.type === "table"
      ? tableData(block, main)
      : block.type === "crosstab"
        ? crosstabData(block, input.results)
        : chartData(block, main);
  const notices: ExportNotice[] = [];
  const cut = Object.entries(input.results).some(
    ([part, r]) => r && (part === "main" ? cutByServer(block, r) : r.truncated),
  );
  if (cut) notices.push(queryCapNotice(block, title, main.rowCount));
  return { ...base, status: "ok", table, notices };
}

/** The document's data blocks with no data, as notices for the requester. */
export function blockNotices(doc: ExportDocument): ExportNotice[] {
  return doc.blocks.flatMap((b) => [
    ...b.notices,
    ...(b.status === "ok"
      ? []
      : [
          {
            code:
              b.status === "error"
                ? ("block_failed" as const)
                : b.status === "omitted"
                  ? ("rows_not_kept" as const)
                  : ("block_unavailable" as const),
            blockId: b.id,
            message: `"${b.title}": ${b.message ?? "no data"}`,
          },
        ]),
  ]);
}

export const rowsLimitedNotice: ExportNotice = {
  code: "rows_limited",
  message: "Your access to this model's rows is limited; the file holds only the rows you can see",
};
