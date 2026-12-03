import { type CellFormatter, type Grid, resultFieldFormat, type Tuple } from "@quackui/report";
import type { CrosstabBlock, ResultColumn, ResultValue, ValueFormat } from "@quackui/shared";
import { CellContent, cellColors, cellProps } from "@/components/report/ConditionalCell";
import { headText } from "@/components/report/CrosstabView";
import { formatValue } from "@/components/report/results";
import { cn } from "@/lib/utils";
import { columnSegments, textWidth } from "./layout";
import { leftOutText, PrintNotes, printedRows } from "./PrintTable";

const cellText = (v: ResultValue | undefined, format?: ValueFormat) =>
  v === undefined ? "" : v === null ? "–" : formatValue(v, undefined, "measure", format);

/** A field's effective format: the block's own, else the result column's model default. */
const formatFor = (block: CrosstabBlock, columns: ResultColumn[] | undefined) => (id?: string) =>
  id === undefined ? undefined : resultFieldFormat(block, columns && { columns }, id);

/** A value cell with its measure's conditional formatting. */
function ValueCell({
  value,
  styleOf,
  format,
  total = false,
  className,
}: {
  value: ResultValue | undefined;
  styleOf?: CellFormatter | null;
  format?: ValueFormat;
  total?: boolean;
  className: string;
}) {
  const style = styleOf?.(value, total) ?? null;
  return (
    <td {...cellProps(style, total)} style={cellColors(style)} className={className}>
      <CellContent style={style} text={cellText(value, format)} />
    </td>
  );
}

/** The space a rule's icon takes beside a value. */
const ICON_WIDTH = 18;

/** Rows sampled to size columns: enough to see typical widths without measuring every cell. */
const SAMPLE_ROWS = 200;

const th = "border-b border-line bg-chrome px-2 py-1.5 font-semibold whitespace-nowrap text-fg-2";
const td = "px-2 py-1 text-right whitespace-nowrap tabular-nums";

/**
 * The column groups of a crosstab split into page-wide segments. A group is one column value
 * combination with its measures; the Total group comes last.
 */
export function crosstabSegments(
  block: CrosstabBlock,
  grid: Grid,
  label: (id: string) => string,
  width: number,
  rows: number,
  columns?: ResultColumn[],
) {
  const formatOf = formatFor(block, columns);
  const nm = block.measures.length;
  const noColumns = block.columns.length === 0;
  const showRowTotal = !!grid.rowTotal || (!!grid.grand && !noColumns);
  const sample = Math.min(rows, SAMPLE_ROWS);
  const rowHeaders = block.rows.map((r, level) => {
    let w = textWidth(label(r));
    for (let i = 0; i < sample; i++)
      w = Math.max(w, textWidth(headText(grid.rowKeys[i]?.[level] ?? null, formatOf(r))));
    return w;
  });
  const measureWidth = (m: string, cell: (ri: number) => ResultValue | undefined, head: string) => {
    const icon = block.measureFormats?.[m]?.rules.some((r) => r.icon) ? ICON_WIDTH : 0;
    let w = textWidth(head);
    for (let i = 0; i < sample; i++)
      w = Math.max(w, textWidth(cellText(cell(i), formatOf(m))) + icon);
    return w;
  };
  const groups = grid.colKeys.map((k, ci) =>
    block.measures.reduce(
      (sum, m, mi) =>
        sum +
        measureWidth(
          m,
          (ri) => grid.cell(ri, ci, mi),
          nm > 1
            ? label(m)
            : k.map((v, level) => headText(v, formatOf(block.columns[level]))).join(" "),
        ),
      0,
    ),
  );
  if (showRowTotal)
    groups.push(
      block.measures.reduce(
        (sum, m, mi) => sum + measureWidth(m, (ri) => grid.rowTotal?.(ri, mi), `Total ${label(m)}`),
        0,
      ),
    );
  const fixed = rowHeaders.reduce((a, b) => a + b, 0);
  const segments = columnSegments(groups, fixed, width);
  return segments.map((ids) => ({
    cols: ids.filter((i) => i < grid.colKeys.length),
    total: showRowTotal && ids.includes(grid.colKeys.length),
  }));
}

/**
 * A crosstab for paper. Every row up to the print limit, headers repeated on each printed page.
 * A crosstab wider than the page is split by columns into successive tables, each repeating the
 * row headers, so no column is cut off.
 */
export function PrintCrosstab({
  block,
  grid,
  label,
  maxRows,
  width,
  formatters,
  columns,
}: {
  block: CrosstabBlock;
  grid: Grid;
  label: (id: string) => string;
  maxRows: number;
  /** The width the crosstab has on the page. */
  width: number;
  /** Conditional formatting, in measure order. */
  formatters?: (CellFormatter | null)[];
  /** The result's columns, for the model default formats they carry. */
  columns?: ResultColumn[];
}) {
  const { shown, leftOut } = printedRows(grid.rowKeys.length, maxRows);
  const rowKeys = grid.rowKeys.slice(0, shown);
  const segments = crosstabSegments(block, grid, label, width, shown, columns);
  const formatOf = formatFor(block, columns);
  const nm = block.measures.length;
  const colLevels = block.columns.length;
  const noColumns = colLevels === 0;
  const hasBottom = (!!grid.colTotal || !!grid.grand) && rowKeys.length > 0;
  const groupCount = grid.colKeys.length;
  const notes = [
    ...(grid.incomplete ? ["Data incomplete: the result hit the row limit."] : []),
    ...(grid.columnsTruncated
      ? [
          `Showing ${grid.colKeys.length.toLocaleString()} of ${grid.totalColumns.toLocaleString()} column combinations.`,
        ]
      : []),
    ...(leftOut > 0 ? [leftOutText(leftOut, maxRows)] : []),
  ];

  const segment = ({ cols, total }: { cols: number[]; total: boolean }, si: number) => {
    const keys = cols.map((ci) => grid.colKeys[ci] as Tuple);
    const headerRows = Array.from({ length: colLevels }, (_, level) => {
      const cells: { key: string; text: string; span: number }[] = [];
      keys.forEach((k, i) => {
        const prefix = JSON.stringify(k.slice(0, level + 1));
        const prev = i > 0 ? JSON.stringify(keys[i - 1]?.slice(0, level + 1)) : null;
        const last = cells[cells.length - 1];
        if (last && prefix === prev) last.span += nm;
        else
          cells.push({
            key: prefix,
            text: headText(k[level] ?? null, formatOf(block.columns[level])),
            span: nm,
          });
      });
      return cells;
    });
    const first = cols[0];
    const last = cols[cols.length - 1];
    return (
      <table
        key={cols.join(",") || "total"}
        data-segment={si}
        className="print-table w-full border-collapse text-xs [&+table]:mt-4"
      >
        {segments.length > 1 && (
          <caption className="pb-1 text-left text-[11px] text-fg-4">
            {first !== undefined && last !== undefined
              ? `Columns ${(first + 1).toLocaleString()}–${(last + 1).toLocaleString()} of ${groupCount.toLocaleString()}${total ? " and totals" : ""}`
              : "Totals"}
          </caption>
        )}
        <thead>
          {headerRows.map((cells, level) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: header levels are positional
            <tr key={level}>
              {level === 0 &&
                block.rows.map((r) => (
                  <th
                    key={r}
                    scope="col"
                    rowSpan={colLevels + (nm > 1 ? 1 : 0)}
                    className={cn(th, "text-left align-bottom")}
                  >
                    {label(r)}
                  </th>
                ))}
              {cells.map((c) => (
                <th key={c.key} colSpan={c.span} className={cn(th, "border-l text-center")}>
                  {c.text}
                </th>
              ))}
              {total && level === 0 && (
                <th colSpan={nm} rowSpan={colLevels} className={cn(th, "border-l text-center")}>
                  Total
                </th>
              )}
            </tr>
          ))}
          {(nm > 1 || noColumns) && (
            <tr>
              {noColumns &&
                block.rows.map((r) => (
                  <th key={r} scope="col" className={cn(th, "text-left")}>
                    {label(r)}
                  </th>
                ))}
              {keys.map((k) =>
                block.measures.map((m) => (
                  <th key={`${JSON.stringify(k)}-${m}`} className={cn(th, "border-l text-right")}>
                    {label(m)}
                  </th>
                )),
              )}
              {total &&
                block.measures.map((m) => (
                  <th key={`t-${m}`} className={cn(th, "border-l text-right")}>
                    {colLevels ? `Total ${nm > 1 ? label(m) : ""}`.trim() : label(m)}
                  </th>
                ))}
            </tr>
          )}
        </thead>
        <tbody>
          {rowKeys.length === 0 && (
            <tr>
              <td
                colSpan={block.rows.length + keys.length * nm + (total ? nm : 0)}
                className="px-2 py-4 text-center text-fg-3"
              >
                No data
              </td>
            </tr>
          )}
          {rowKeys.map((rk, ri) => (
            <tr key={JSON.stringify(rk)} className="border-b border-line-soft">
              {rk.map((v, level) => (
                <th
                  key={block.rows[level] ?? level}
                  scope="row"
                  className="px-2 py-1 text-left font-normal whitespace-nowrap"
                >
                  {headText(v, formatOf(block.rows[level]))}
                </th>
              ))}
              {cols.map((ci) =>
                block.measures.map((m, mi) => (
                  <ValueCell
                    key={`${ci}-${m}`}
                    value={grid.cell(ri, ci, mi)}
                    styleOf={formatters?.[mi]}
                    format={formatOf(m)}
                    className={cn(td, "border-l border-line-soft")}
                  />
                )),
              )}
              {total &&
                block.measures.map((m, mi) => (
                  <ValueCell
                    key={`t-${m}`}
                    value={grid.rowTotal?.(ri, mi)}
                    styleOf={formatters?.[mi]}
                    format={formatOf(m)}
                    total
                    className={cn(td, "border-l border-line font-semibold")}
                  />
                ))}
            </tr>
          ))}
          {hasBottom && (
            <tr className="border-t-2 border-line bg-chrome font-semibold">
              <th scope="row" colSpan={block.rows.length} className="px-2 py-1 text-left">
                Total
              </th>
              {cols.map((ci) =>
                block.measures.map((m, mi) => (
                  <ValueCell
                    key={`${ci}-${m}`}
                    value={
                      grid.colTotal
                        ? grid.colTotal(ci, mi)
                        : noColumns
                          ? grid.grand?.(mi)
                          : undefined
                    }
                    styleOf={formatters?.[mi]}
                    format={formatOf(m)}
                    total
                    className={cn(td, "border-l border-line-soft")}
                  />
                )),
              )}
              {total &&
                block.measures.map((m, mi) => (
                  <ValueCell
                    key={`g-${m}`}
                    value={grid.grand?.(mi)}
                    styleOf={formatters?.[mi]}
                    format={formatOf(m)}
                    total
                    className={cn(td, "border-l border-line")}
                  />
                ))}
            </tr>
          )}
        </tbody>
      </table>
    );
  };

  return (
    <div className="print-grid">
      {segments.map(segment)}
      <PrintNotes notes={notes} />
    </div>
  );
}
