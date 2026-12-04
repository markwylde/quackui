import { type CellFormatter, type Grid, resultFieldFormat, valueLabel } from "@quackui/report";
import {
  type CrosstabBlock,
  MASK,
  type ResultColumn,
  type ResultValue,
  rowsPerPage,
  type ValueFormat,
} from "@quackui/shared";
import { Fragment, memo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { CellContent, cellColors, cellProps } from "./ConditionalCell";
import { formatValue } from "./results";
import { type DrillHandler, DrillValue, pageCountFor, RowPager } from "./TableView";
import { type ThroughHandler, ThroughValue } from "./through";

/** Shows a cell: a missing combination is blank, an empty measure is "–". */
const cellText = (v: ResultValue | undefined, format?: ValueFormat) =>
  v === undefined ? "" : v === null ? "–" : formatValue(v, undefined, "measure", format);

/** A row or column header value, in its dimension's format. */
export const headText = (v: ResultValue, format?: ValueFormat) =>
  v === null || !format ? valueLabel(v) : formatValue(v, undefined, "dimension", format);

/** A value cell with its measure's formatting. */
function ValueCell({
  value,
  styleOf,
  format,
  total = false,
  className,
  through,
  point,
  ...rest
}: {
  value: ResultValue | undefined;
  through?: ThroughHandler;
  /** The cell's measure and dimension values, for drill-through. */
  point?: { measure: string; values: Record<string, ResultValue> };
  styleOf: CellFormatter | null | undefined;
  format?: ValueFormat;
  total?: boolean;
  className: string;
  "data-part"?: string;
  "data-field"?: string;
}) {
  const style = styleOf?.(value, total) ?? null;
  const text = cellText(value, format);
  return (
    <td {...rest} {...cellProps(style, total)} style={cellColors(style)} className={className}>
      <CellContent style={style} text={text}>
        {through && point && value !== undefined && value !== MASK ? (
          <ThroughValue through={through} point={point} text={text} styled={!!style} />
        ) : undefined}
      </CellContent>
    </td>
  );
}

export const CrosstabView = memo(function CrosstabView({
  block,
  grid,
  label,
  drill,
  through,
  formatters,
  columns,
}: {
  block: CrosstabBlock;
  grid: Grid;
  label: (id: string) => string;
  drill?: DrillHandler;
  through?: ThroughHandler;
  /** Conditional formatting, in measure order. */
  formatters?: (CellFormatter | null)[];
  /** The result's columns, for the model default formats they carry. */
  columns?: ResultColumn[];
}) {
  const formatOf = (id: string | undefined) =>
    id === undefined ? undefined : resultFieldFormat(block, columns && { columns }, id);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pager, setPager] = useState<{ key: Grid; page: number }>({ key: grid, page: 0 });
  const pageSize = rowsPerPage(block);
  const pageCount = pageCountFor(grid.rowKeys.length, pageSize);
  const page = pager.key === grid ? Math.min(pager.page, pageCount - 1) : 0;
  // Paging off is an infinite page: everything from row 0.
  const start = pageCount > 1 ? page * pageSize : 0;
  const visibleRows = grid.rowKeys.slice(start, start + pageSize);
  const goToPage = (next: number) => {
    setPager({ key: grid, page: next });
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  };

  const nm = block.measures.length;
  const noColumns = block.columns.length === 0;
  // The Total column holds row totals and, at the bottom, the grand total; each total option
  // shows on its own.
  const showRowTotal = !!grid.rowTotal || (!!grid.grand && !noColumns);
  const hasBottom = !!grid.colTotal || !!grid.grand;
  const colLevels = block.columns.length;

  // Header rows: one per column dimension, spanning runs of equal prefixes, then measure names.
  const headerRows = Array.from({ length: colLevels }, (_, level) => {
    const cells: { key: string; text: string; span: number }[] = [];
    grid.colKeys.forEach((k, ci) => {
      const prefix = JSON.stringify(k.slice(0, level + 1));
      const prev = ci > 0 ? JSON.stringify(grid.colKeys[ci - 1]?.slice(0, level + 1)) : null;
      if (prefix === prev) (cells[cells.length - 1] as { span: number }).span += nm;
      else
        cells.push({
          key: prefix,
          text: headText(k[level] ?? null, formatOf(block.columns[level])),
          span: nm,
        });
    });
    return cells;
  });
  const th = "px-3 py-1.5 font-medium whitespace-nowrap";
  // A cell's context: its row and column values; a total leaves its side out.
  const at = (m: string, rk?: readonly ResultValue[], ck?: readonly ResultValue[]) =>
    through
      ? {
          measure: m,
          values: Object.fromEntries([
            ...(rk ? block.rows.map((id, i) => [id, rk[i] ?? null]) : []),
            ...(ck ? block.columns.map((id, i) => [id, ck[i] ?? null]) : []),
          ]),
        }
      : undefined;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        data-report-table-viewport
        className="block-scroll max-h-[32rem] min-h-0 flex-1 overflow-auto"
      >
        <table className="w-full text-sm">
          <thead
            className={cn(
              "bg-stone-50 text-xs text-stone-500",
              block.fixedHeaders !== false && "sticky top-0 z-10",
            )}
          >
            {headerRows.map((cells, level) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: header levels are positional
              <tr key={level}>
                {level === 0 &&
                  block.rows.map((r) => (
                    <th
                      key={r}
                      rowSpan={colLevels + (nm > 1 ? 1 : 0)}
                      data-part="row"
                      data-field={r}
                      className={cn(th, "text-left align-bottom")}
                    >
                      {label(r)}
                    </th>
                  ))}
                {cells.map((c) => (
                  <th
                    key={c.key}
                    colSpan={c.span}
                    data-part="crossColumn"
                    data-field={block.columns[level]}
                    className={cn(th, "border-l border-stone-200 text-center")}
                  >
                    {c.text}
                  </th>
                ))}
                {showRowTotal && level === 0 && (
                  <th
                    colSpan={nm}
                    rowSpan={colLevels}
                    className={cn(th, "border-l border-stone-300 text-center")}
                  >
                    Total
                  </th>
                )}
              </tr>
            ))}
            {(nm > 1 || colLevels === 0) && (
              <tr>
                {colLevels === 0 &&
                  block.rows.map((r) => (
                    <th key={r} data-part="row" data-field={r} className={cn(th, "text-left")}>
                      {label(r)}
                    </th>
                  ))}
                {grid.colKeys.map((ck) =>
                  block.measures.map((m) => (
                    <th
                      key={`${JSON.stringify(ck)}-${m}`}
                      data-part="value"
                      data-field={m}
                      className={cn(th, "border-l border-stone-200 text-right")}
                    >
                      {label(m)}
                    </th>
                  )),
                )}
                {showRowTotal &&
                  block.measures.map((m) => (
                    <th
                      key={`t-${m}`}
                      data-part="value"
                      data-field={m}
                      className={cn(th, "border-l border-stone-300 text-right")}
                    >
                      {colLevels ? `Total ${nm > 1 ? label(m) : ""}`.trim() : label(m)}
                    </th>
                  ))}
              </tr>
            )}
          </thead>
          <tbody className="divide-y divide-stone-100">
            {grid.rowKeys.length === 0 && (
              <tr>
                <td
                  colSpan={block.rows.length + grid.colKeys.length * nm + 1}
                  className="px-3 py-6 text-center text-stone-400"
                >
                  No data
                </td>
              </tr>
            )}
            {visibleRows.map((rk, offset) => {
              const ri = start + offset;
              const prev = visibleRows[offset - 1];
              const rowMap = Object.fromEntries(block.rows.map((id, i) => [id, rk[i] ?? null]));
              return (
                <tr key={JSON.stringify(rk)}>
                  {rk.map((v, level) => {
                    // Repeated outer values are shown once per page.
                    const repeated =
                      level < rk.length - 1 &&
                      prev &&
                      JSON.stringify(prev.slice(0, level + 1)) ===
                        JSON.stringify(rk.slice(0, level + 1));
                    const field = block.rows[level] as string;
                    return (
                      <th
                        key={field}
                        scope="row"
                        data-part="row"
                        data-field={field}
                        className="px-3 py-1.5 text-left font-normal whitespace-nowrap"
                      >
                        {repeated ? (
                          ""
                        ) : (
                          <DrillValue
                            field={field}
                            value={v}
                            row={rowMap}
                            text={headText(v, formatOf(field))}
                            drill={drill}
                          />
                        )}
                      </th>
                    );
                  })}
                  {grid.colKeys.map((ck, ci) =>
                    block.measures.map((m, mi) => (
                      <ValueCell
                        key={`${JSON.stringify(ck)}-${m}`}
                        data-part="value"
                        data-field={m}
                        value={grid.cell(ri, ci, mi)}
                        through={through}
                        point={at(m, rk, ck)}
                        styleOf={formatters?.[mi]}
                        format={formatOf(m)}
                        className="border-l border-stone-100 px-3 py-1.5 text-right tabular-nums"
                      />
                    )),
                  )}
                  {showRowTotal &&
                    block.measures.map((m, mi) => (
                      <ValueCell
                        key={`t-${m}`}
                        data-field={m}
                        value={grid.rowTotal?.(ri, mi)}
                        through={through}
                        point={at(m, rk)}
                        styleOf={formatters?.[mi]}
                        format={formatOf(m)}
                        total
                        className="border-l border-stone-300 px-3 py-1.5 text-right font-semibold tabular-nums"
                      />
                    ))}
                </tr>
              );
            })}
            {hasBottom && grid.rowKeys.length > 0 && (
              <tr className="border-t-2 border-stone-300 bg-stone-50 font-semibold">
                <th scope="row" colSpan={block.rows.length} className="px-3 py-1.5 text-left">
                  Total
                </th>
                {grid.colKeys.map((ck, ci) =>
                  block.measures.map((m, mi) => (
                    <ValueCell
                      key={`${JSON.stringify(ck)}-${m}`}
                      value={
                        grid.colTotal
                          ? grid.colTotal(ci, mi)
                          : noColumns
                            ? grid.grand?.(mi)
                            : undefined
                      }
                      data-field={m}
                      through={through}
                      point={at(m, undefined, noColumns ? undefined : ck)}
                      styleOf={formatters?.[mi]}
                      format={formatOf(m)}
                      total
                      className="border-l border-stone-100 px-3 py-1.5 text-right tabular-nums"
                    />
                  )),
                )}
                {showRowTotal &&
                  block.measures.map((m, mi) => (
                    <Fragment key={`g-${m}`}>
                      <ValueCell
                        data-field={m}
                        value={grid.grand?.(mi)}
                        through={through}
                        point={at(m)}
                        styleOf={formatters?.[mi]}
                        format={formatOf(m)}
                        total
                        className="border-l border-stone-300 px-3 py-1.5 text-right tabular-nums"
                      />
                    </Fragment>
                  ))}
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <RowPager
        page={page}
        pageSize={pageSize}
        total={grid.rowKeys.length}
        more={grid.incomplete}
        onPage={goToPage}
      />
    </div>
  );
});
