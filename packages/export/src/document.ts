import {
  blockFields,
  type CellStyle,
  compareTuples,
  crosstabFormatters,
  cutByServer,
  formatValue,
  type Grid,
  isOther,
  kpiValues,
  maskResults,
  OTHER_LABEL,
  pivot,
  remapFolds,
  resultFieldFormat,
  scaleRows,
  sectionKey,
  sectionSplitter,
  sectionValues,
  tableFormatter,
  valueLabel,
} from "@quackui/report";
import type {
  Block,
  ColumnFormat,
  CrosstabBlock,
  DataBlock,
  ExportFact,
  ExportNotice,
  KpiBlock,
  QueryResult,
  ResolvedPeriodInfo,
  ResultColumn,
  ResultValue,
  RowScope,
  RunPart,
  TableBlock,
  TabSection,
} from "@quackui/shared";
import { blockTypeName } from "@quackui/shared";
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
  /** Rows that are totals, not data (a crosstab's Total row, one per section). */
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
  type: DataBlock["type"];
  title: string;
  /** The name of its tab, when the report has more than one. */
  tab?: string;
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
  block.title?.trim() || `${blockTypeName(block.type)} ${index + 1}`;

function columnIndex(result: QueryResult) {
  const pos = new Map(result.columns.map((c, i) => [c.id, i]));
  return (id: string) => pos.get(id);
}

const queryCapNotice = (block: DataBlock, title: string, rows: number): ExportNotice => ({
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
      const format = c.format ?? rc.format;
      return { kind: rc.kind, role: rc.role, ...(format ? { format } : {}) };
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
function chartData(block: DataBlock, main: QueryResult, lead: string[] = []): ExportTable {
  const at = columnIndex(main);
  const ids = [...new Set([...lead, ...blockFields(block)])].filter((id) => at(id) !== undefined);
  const idx = ids.map((id) => at(id) as number);
  return {
    columns: idx.map((i) => {
      const rc = main.columns[i] as ResultColumn;
      const format = resultFieldFormat(block, main, rc.id);
      return { kind: rc.kind, role: rc.role, ...(format ? { format } : {}) };
    }),
    header: [idx.map((i) => (main.columns[i] as ResultColumn).label)],
    // A folded field's "Other" rows read "Other", never an empty value (charts-cut-off-data).
    rows: main.rows.map((row, r) =>
      idx.map((i, j) => (isOther(main, r, ids[j]) ? OTHER_LABEL : (row[i] ?? null))),
    ),
    rowHeaderColumns: 0,
  };
}

const PERCENT: ColumnFormat = { kind: "percent", decimals: 1 };

/**
 * A KPI as one row (kpi-tiles D6), or one row per section after the section column: the value,
 * then its target and comparison when it has them.
 */
function kpiData(block: KpiBlock, results: BlockResults, section?: TabSection): ExportTable {
  const main = results.main as QueryResult;
  const measure = main.columns.find((c) => c.id === block.measure);
  const valueFormat = block.format ?? measure?.format;
  const num = (format?: ColumnFormat): ExportColumn => ({
    kind: "number",
    role: "measure",
    ...(format ? { format } : {}),
  });
  const columns: ExportColumn[] = [num(valueFormat)];
  const header = [measure?.label ?? block.measure ?? "Value"];
  if (block.target) {
    const targetFormat =
      block.target.kind === "measure"
        ? main.columns.find((c) => c.id === (block.target as { field: string }).field)?.format
        : valueFormat;
    columns.push(num(targetFormat), num(PERCENT));
    header.push("Target", "% of target");
  }
  if (block.comparison) {
    columns.push(num(valueFormat), num(valueFormat), num(PERCENT));
    header.push("Previous", "Change", "Change %");
  }
  const row = (parts: BlockResults): ResultValue[] => {
    const k = kpiValues(block, parts);
    return [
      k.value,
      ...(block.target ? [k.target ?? null, k.ofTarget ?? null] : []),
      ...(block.comparison ? [k.previous ?? null, k.change ?? null, k.changePct ?? null] : []),
    ];
  };
  if (!section) return { columns, header: [header], rows: [row(results)], rowHeaderColumns: 0 };
  const values = sectionValues(section, [results.main, results.comparison]);
  const split = sectionSplitter(block, section.field, results);
  const sectionColumn = main.columns.find((c) => c.id === section.field);
  return {
    columns: [
      {
        kind: sectionColumn?.kind ?? "text",
        role: "dimension",
        ...(sectionColumn?.format ? { format: sectionColumn.format } : {}),
      },
      ...columns,
    ],
    header: [[sectionColumn?.label ?? section.field, ...header]],
    rows: values.map((value) => [value, ...row(split(value))]),
    rowHeaderColumns: 0,
  };
}

/** The most cells a crosstab grid may expand to before any writer limit applies. */
export const MAX_CROSSTAB_CELLS = 5_000_000;

/** The rows of a block in section order, and the values in that order. */
function bySection(section: TabSection, main: QueryResult) {
  const at = main.columns.findIndex((c) => c.id === section.field);
  const values = sectionValues(section, [main]);
  const rank = new Map(values.map((v, i) => [sectionKey(v), i]));
  const order = main.rows.map((_, i) => i);
  const rankOf = (i: number) => rank.get(sectionKey(main.rows[i]?.[at] ?? null)) ?? 0;
  order.sort((a, b) => rankOf(a) - rankOf(b));
  const rows = order.map((i) => main.rows[i] as ResultValue[]);
  const folds = remapFolds(main.folds, order);
  return { values, main: { ...main, rows, ...(folds ? { folds } : {}) } };
}

/**
 * The crosstab grid with every column combination and the totals it shows. A sectioned crosstab
 * is one grid: each section's rows and totals in turn, under the columns of all sections.
 */
function crosstabData(
  block: CrosstabBlock,
  results: BlockResults,
  section?: TabSection,
): ExportTable {
  const main = results.main as QueryResult;
  const all = { maxColumns: Number.POSITIVE_INFINITY };
  const values = section ? sectionValues(section, [main]) : [];
  const split = section ? sectionSplitter(block, section.field, results) : null;
  const grids: { value: ResultValue; grid: Grid }[] =
    split && values.length
      ? values.map((value) => {
          const part = split(value);
          return { value, grid: pivot(block, { ...part, main: part.main as QueryResult }, all) };
        })
      : [{ value: null, grid: pivot(block, { ...results, main }, all) }];
  const first = grids[0]?.grid as Grid;
  /** The section's own column, unless the crosstab already shows it. */
  const lead =
    section && ![...block.rows, ...block.columns].includes(section.field) ? [section.field] : [];
  const colKeys = [
    ...new Map(grids.flatMap((g) => g.grid.colKeys.map((k) => [JSON.stringify(k), k]))).values(),
  ].sort(compareTuples);
  const rowCount = grids.reduce((n, g) => n + g.grid.rowKeys.length + 1, 0);
  const cells = rowCount * (colKeys.length + 1) * block.measures.length;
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
  const showRowTotal = !!first.rowTotal || (!!first.grand && !noColumns);
  const hasBottom = !!first.colTotal || !!first.grand;
  const levels = block.columns.length;
  const heads = [...lead, ...block.rows];

  const formatOf = (id: string) => resultFieldFormat(block, main, id);
  const withFormat = (id: string, column: ExportColumn): ExportColumn => {
    const format = formatOf(id);
    return format ? { ...column, format } : column;
  };
  const rowCols: ExportColumn[] = heads.map((id) =>
    withFormat(id, { kind: kindOf(id), role: "dimension" }),
  );
  const measureCol = (m: string): ExportColumn =>
    withFormat(m, { kind: kindOf(m), role: "measure" });
  /** A column header's text, in its dimension's effective format. */
  const headText = (id: string | undefined, v: ResultValue) => {
    const format = id === undefined ? undefined : formatOf(id);
    return v === null || !format || !id
      ? valueLabel(v)
      : formatValue(v, kindOf(id), "dimension", format);
  };
  const columns: ExportColumn[] = [
    ...rowCols,
    ...colKeys.flatMap(() => block.measures.map(measureCol)),
    ...(showRowTotal ? block.measures.map(measureCol) : []),
  ];

  const header: string[][] = [];
  for (let level = 0; level < levels; level++) {
    header.push([
      ...heads.map(() => ""),
      ...colKeys.flatMap((k) =>
        block.measures.map(() => headText(block.columns[level], k[level] ?? null)),
      ),
      ...(showRowTotal ? block.measures.map(() => (level === 0 ? "Total" : "")) : []),
    ]);
  }
  header.push([
    ...heads.map(label),
    ...colKeys.flatMap(() => block.measures.map(label)),
    ...(showRowTotal
      ? block.measures.map((m) => (levels ? `Total ${nm > 1 ? label(m) : ""}`.trim() : label(m)))
      : []),
  ]);

  const cell = (v: ResultValue | undefined): ResultValue => (v === undefined ? null : v);
  type ValueAt = (column: number, measure: number) => ResultValue | undefined;
  /** Per output row: its values by column (the last is the total column), and if it is a total. */
  const lines: { value: ValueAt; footer: boolean }[] = [];
  const rows: ResultValue[][] = [];
  let footerRows = 0;
  const push = (head: ResultValue[], value: ValueAt, footer: boolean) => {
    lines.push({ value, footer });
    if (footer) footerRows++;
    const shown = showRowTotal ? colKeys.length + 1 : colKeys.length;
    const out = [...head];
    for (let c = 0; c < shown; c++) for (let m = 0; m < nm; m++) out.push(cell(value(c, m)));
    rows.push(out);
  };
  for (const { value, grid } of grids) {
    const own = new Map(grid.colKeys.map((k, i) => [JSON.stringify(k), i]));
    const ci = colKeys.map((k) => own.get(JSON.stringify(k)));
    const prefix = lead.length ? [value] : [];
    const at = (c: number, get: (own: number) => ResultValue | undefined) => {
      const i = ci[c];
      return i === undefined ? undefined : get(i);
    };
    grid.rowKeys.forEach((rk, r) => {
      push(
        [...prefix, ...rk],
        (c, m) => (c === colKeys.length ? grid.rowTotal?.(r, m) : at(c, (i) => grid.cell(r, i, m))),
        false,
      );
    });
    if (!hasBottom || !grid.rowKeys.length) continue;
    push(
      [...prefix, ...block.rows.map((_, i) => (i === 0 ? "Total" : null))],
      (c, m) =>
        c === colKeys.length
          ? grid.grand?.(m)
          : grid.colTotal
            ? at(c, (i) => grid.colTotal?.(i, m))
            : noColumns
              ? grid.grand?.(m)
              : undefined,
      true,
    );
  }
  const formatters = crosstabFormatters(
    block,
    section ? scaleRows(block, main, section.field) : main,
    section ? null : first,
  );
  const styleAt = (r: number, c: number) => {
    const at = c - heads.length;
    const line = lines[r];
    if (at < 0 || !line) return null;
    const mi = at % nm;
    const ci = Math.floor(at / nm);
    return formatters[mi]?.(line.value(ci, mi), line.footer || ci === colKeys.length) ?? null;
  };
  return {
    columns,
    header,
    rows,
    ...(formatters.some(Boolean) ? { styleAt } : {}),
    rowHeaderColumns: heads.length,
    footerRows,
  };
}

/**
 * A block's data. In a sectioned tab it is one table with every section's rows in section order,
 * the section dimension first unless the block already shows it.
 */
function blockData(block: DataBlock, results: BlockResults, section?: TabSection): ExportTable {
  const main = results.main as QueryResult;
  if (block.type === "crosstab") return crosstabData(block, results, section);
  if (block.type === "kpi") return kpiData(block, results, section);
  if (!section) return block.type === "table" ? tableData(block, main) : chartData(block, main);
  const ordered = bySection(section, main).main;
  if (block.type === "chart") return chartData(block, ordered, [section.field]);
  const shown = block.columns.some((c) => c.field === section.field);
  return tableData(
    shown ? block : { ...block, columns: [{ field: section.field }, ...block.columns] },
    ordered,
  );
}

/** Shapes one block for export (design D1), with the section of its tab. */
export function buildBlock(
  block: DataBlock,
  index: number,
  input: BlockInput,
  opts: { section?: TabSection; tab?: string } = {},
): ExportBlock {
  const title = blockTitle(block, index);
  const base = {
    id: block.id,
    type: block.type,
    title,
    ...(opts.tab !== undefined ? { tab: opts.tab } : {}),
  };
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
  const table = blockData(block, maskResults(input.results), opts.section);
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

export const columnsMaskedNotice: ExportNotice = {
  code: "columns_masked",
  message: "Some columns are masked by column security",
};
