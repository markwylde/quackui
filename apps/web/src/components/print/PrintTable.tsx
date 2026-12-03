import { cutByMaxRows, cutByServer, tableFormatter } from "@quackui/report";
import type { QueryResult, TableBlock } from "@quackui/shared";
import { CellContent, cellColors, cellProps } from "@/components/report/ConditionalCell";
import { formatValue } from "@/components/report/results";
import { cn } from "@/lib/utils";

const ALIGN = { left: "text-left", center: "text-center", right: "text-right" } as const;

/** The columns a table shows, in its order, with their header text, alignment and format. */
export function printColumns(block: TableBlock, result: QueryResult, scale = result) {
  const pos = new Map(result.columns.map((c, i) => [c.id, i]));
  return block.columns.flatMap((s) => {
    const i = pos.get(s.field);
    const col = i === undefined ? undefined : result.columns[i];
    if (i === undefined || !col) return [];
    const numeric = col.role === "measure" || col.kind === "number";
    return [
      {
        id: s.field,
        i,
        col,
        s,
        styleOf: tableFormatter(scale, s),
        label: s.label || col.label,
        align: s.align ?? (numeric ? "right" : "left"),
      },
    ];
  });
}

/** Rows a printout keeps and how many it leaves out. */
export function printedRows(total: number, maxRows: number) {
  const shown = Math.min(total, maxRows);
  return { shown, leftOut: total - shown };
}

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

/** "1,000 rows left out: …" for rows cut by the print row limit. */
export function leftOutText(leftOut: number, maxRows: number) {
  return `${plural(leftOut, "row")} left out: only the first ${maxRows.toLocaleString()} rows of a table are shown.`;
}

/** Notes under a printed table or crosstab: what it doesn't show, never silently. */
export function PrintNotes({ notes }: { notes: string[] }) {
  if (!notes.length) return null;
  return (
    <ul className="print-notes mt-1 px-3 text-xs text-warn-fg">
      {notes.map((n) => (
        <li key={n}>{n}</li>
      ))}
    </ul>
  );
}

/**
 * A table for paper: every returned row up to the print limit, with the header repeated on each
 * printed page and no row split across pages. Text wraps instead of being cut off.
 */
export function PrintTable({
  block,
  result,
  scale,
  maxRows,
}: {
  block: TableBlock;
  result: QueryResult;
  /** In a section: the block's rows across all sections, which set its colour scales' ends. */
  scale?: QueryResult;
  maxRows: number;
}) {
  const cols = printColumns(block, result, scale);
  const total = Math.max(result.rows.length, result.rowCount);
  const { shown, leftOut } = printedRows(total, maxRows);
  const rows = result.rows.slice(0, shown);
  const notes = [
    ...(cutByServer(block, result)
      ? [
          `Data incomplete: the result hit the row limit at ${result.rows.length.toLocaleString()} rows.`,
        ]
      : []),
    ...(result.limitedPartitions && cutByMaxRows(block, result)
      ? [`Showing the first ${result.rows.length.toLocaleString()} rows.`]
      : []),
    ...(leftOut > 0 ? [leftOutText(leftOut, maxRows)] : []),
  ];
  return (
    <div className="print-grid">
      <table className="print-table w-full border-collapse text-xs">
        <thead>
          <tr>
            {cols.map(({ id, label, align }) => (
              <th
                key={id}
                scope="col"
                className={cn(
                  "border-b border-line bg-chrome px-2 py-1.5 font-semibold break-words text-fg-2",
                  ALIGN[align],
                )}
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={cols.length || 1} className="px-2 py-4 text-center text-fg-3">
                {result.rowScope === "none" ? "No data is available to you" : "No data"}
              </td>
            </tr>
          )}
          {rows.map((row, r) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional and never reorder
            <tr key={r} className="border-b border-line-soft">
              {cols.map(({ id, i, col, s, align, styleOf }) => {
                const value = row[i] ?? null;
                const style = styleOf?.(value) ?? null;
                return (
                  <td
                    key={id}
                    {...cellProps(style)}
                    style={cellColors(style)}
                    className={cn("px-2 py-1 align-top break-words tabular-nums", ALIGN[align])}
                  >
                    <CellContent
                      style={style}
                      text={formatValue(value, col.kind, col.role, s.format ?? col.format)}
                    />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <PrintNotes notes={notes} />
    </div>
  );
}
