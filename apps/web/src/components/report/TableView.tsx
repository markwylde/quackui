import { tableFormatter } from "@quackui/report";
import {
  DEFAULT_PAGE_SIZE,
  MASK,
  type QueryResult,
  type ResultValue,
  rowsPerPage,
  type TableBlock,
  type TableColumn,
} from "@quackui/shared";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { memo, type ReactNode, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CellContent, cellColors, cellProps } from "./ConditionalCell";
import { formatValue } from "./results";
import { type ThroughHandler, ThroughValue } from "./through";

/** Rows per page for a block that doesn't set its own. */
export const TABLE_PAGE_SIZE = DEFAULT_PAGE_SIZE;

/** Pages needed for a row count; one when paging is off (an infinite page size). */
export const pageCountFor = (rows: number, pageSize: number) =>
  Math.max(1, Math.ceil(rows / pageSize));

const EMPTY_ROW: Record<string, ResultValue> = {};

export type DrillHandler = {
  can: (field: string) => boolean;
  drill: (field: string, value: ResultValue, row: Record<string, ResultValue>) => void;
  /** Set when a click selects the value to filter other blocks instead of drilling. */
  selected?: (field: string, value: ResultValue) => boolean;
  /** False for a row, by its index in the shown result, that nothing is drilled from (a chart's "Other"). */
  allows?: (row: number) => boolean;
};

export function RowPager({
  page,
  pageSize,
  total,
  more,
  onPage,
}: {
  page: number;
  pageSize: number;
  total: number;
  more?: boolean;
  onPage: (next: number) => void;
}) {
  if (total <= pageSize) return null;
  const pages = Math.ceil(total / pageSize);
  const start = page * pageSize + 1;
  const end = Math.min((page + 1) * pageSize, total);
  return (
    <nav
      aria-label="Table pages"
      className="flex shrink-0 items-center justify-between gap-2 border-t border-stone-100 px-3 py-1 text-xs text-stone-500"
    >
      <span className="tabular-nums">
        Rows {start.toLocaleString()}–{end.toLocaleString()} of {total.toLocaleString()}
        {more ? "+" : ""}
      </span>
      <div className="flex items-center gap-1">
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-6"
          aria-label="Previous page"
          disabled={page <= 0}
          onClick={() => onPage(page - 1)}
        >
          <ChevronLeft className="size-3.5" />
        </Button>
        <span className="tabular-nums">
          {page + 1} / {pages.toLocaleString()}
        </span>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-6"
          aria-label="Next page"
          disabled={page >= pages - 1}
          onClick={() => onPage(page + 1)}
        >
          <ChevronRight className="size-3.5" />
        </Button>
      </div>
    </nav>
  );
}

export function DrillValue({
  field,
  value,
  row,
  text,
  drill,
  styled = false,
}: {
  field: string;
  value: ResultValue;
  row: Record<string, ResultValue>;
  text: string;
  drill?: DrillHandler;
  /** The cell is conditionally formatted: the link takes its text colour. */
  styled?: boolean;
}) {
  if (!drill || value === null || !drill.can(field)) return <>{text}</>;
  if (drill.selected) {
    const on = drill.selected(field, value);
    return (
      <button
        type="button"
        aria-pressed={on}
        onClick={() => drill.drill(field, value, row)}
        className={cn(
          "-mx-1 rounded px-1 text-left decoration-dotted underline-offset-2 hover:underline",
          on
            ? "bg-duck-100 font-semibold text-fg ring-1 ring-duck-400"
            : styled
              ? "text-inherit"
              : "text-stone-900",
        )}
        title={on ? `Clear the selection of ${text}` : `Filter other blocks by ${text}`}
      >
        {text}
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={() => drill.drill(field, value, row)}
      className={cn(
        "text-left underline decoration-duck-400 decoration-2 underline-offset-2 hover:decoration-duck-600",
        styled ? "text-inherit" : "font-medium text-stone-900",
      )}
      title={`Drill into ${text}`}
    >
      {text}
    </button>
  );
}

/** How a column's text lines up: its own choice, else numbers right and the rest left. */
const ALIGN = { left: "text-left", center: "text-center", right: "text-right" } as const;

export const TableView = memo(function TableView({
  block,
  result,
  scale = result,
  drill,
  through,
  columns,
  headerExtra,
}: {
  block: TableBlock;
  result: QueryResult;
  /** Measure cells open the rows behind them, or another report. */
  through?: ThroughHandler;
  /** The rows that set colour scales' ends, when they are more than those shown. */
  scale?: QueryResult;
  drill?: DrillHandler;
  /** Column settings to show, when newer than the block the data came from (the editor's). */
  columns?: TableColumn[];
  /** Editor controls drawn inside each header cell (the resize handle). */
  headerExtra?: (field: string) => ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pager, setPager] = useState<{ key: QueryResult; page: number }>({ key: result, page: 0 });
  const pageSize = rowsPerPage(block);
  const pageCount = pageCountFor(result.rows.length, pageSize);
  const page = pager.key === result ? Math.min(pager.page, pageCount - 1) : 0;
  // Paging off is an infinite page: everything from row 0.
  const start = pageCount > 1 ? page * pageSize : 0;
  const rows = result.rows.slice(start, start + pageSize);

  const pos = new Map(result.columns.map((c, i) => [c.id, i]));
  const settings = new Map((columns ?? block.columns).map((c) => [c.field, c]));
  // Scale ends come from every returned row, so a value keeps its colour from page to page.
  const shownColumns = columns ?? block.columns;
  const formatKey = JSON.stringify(shownColumns.map((c) => [c.field, c.conditional, c.format]));
  // biome-ignore lint/correctness/useExhaustiveDependencies: the columns' formatting is in formatKey
  const formatters = useMemo(
    () => new Map(shownColumns.map((c) => [c.field, tableFormatter(scale, c)])),
    [scale, formatKey],
  );
  const cols = block.columns
    .map((c) => ({ id: c.field, i: pos.get(c.field) ?? -1 }))
    .filter((c) => c.i >= 0)
    .map(({ id, i }) => {
      const col = result.columns[i] as QueryResult["columns"][number];
      const s = settings.get(id);
      const numeric = col.role === "measure" || col.kind === "number";
      const align = ALIGN[s?.align ?? (numeric ? "right" : "left")];
      const width =
        s?.width !== undefined
          ? { width: s.width, minWidth: s.width, maxWidth: s.width }
          : undefined;
      return { id, i, col, s, align, width, styleOf: formatters.get(id) };
    });

  const goToPage = (next: number) => {
    setPager({ key: result, page: next });
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        data-report-table-viewport
        className="block-scroll max-h-[32rem] min-h-0 flex-1 overflow-auto"
      >
        <table className="w-full text-left text-sm">
          <thead
            className={cn(
              "bg-stone-50 text-xs font-medium text-stone-500",
              block.fixedHeaders !== false && "sticky top-0 z-10",
            )}
          >
            <tr>
              {cols.map(({ id, col, s, align, width }, i) => (
                <th
                  key={id}
                  data-col-index={i}
                  data-part="column"
                  data-field={id}
                  style={width}
                  className={cn("relative px-3 py-2", align, width && "truncate")}
                >
                  {s?.label || col.label}
                  {headerExtra?.(id)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {result.rows.length === 0 && (
              <tr>
                <td colSpan={cols.length} className="px-3 py-6 text-center text-stone-400">
                  {result.rowScope === "none" ? "No data is available to you" : "No data"}
                </td>
              </tr>
            )}
            {rows.map((row, offset) => {
              const r = start + offset;
              const rowDrill = drill?.allows?.(r) === false ? undefined : drill;
              const byField =
                drill || through
                  ? Object.fromEntries(cols.map(({ id, i }) => [id, row[i] ?? null]))
                  : EMPTY_ROW;
              const dims = through
                ? Object.fromEntries(
                    cols
                      .filter((c) => c.col.role === "dimension")
                      .map(({ id }) => [id, byField[id] ?? null]),
                  )
                : EMPTY_ROW;
              return (
                <tr key={r}>
                  {cols.map(({ id, i, col, s, align, width, styleOf }) => {
                    const v = row[i] ?? null;
                    const text = col.masked
                      ? MASK
                      : formatValue(v, col.kind, col.role, s?.format ?? col.format);
                    const style = styleOf?.(v) ?? null;
                    return (
                      <td
                        key={id}
                        data-part="column"
                        data-field={id}
                        {...cellProps(style)}
                        style={{ ...width, ...cellColors(style) }}
                        className={cn("px-3 py-1.5 tabular-nums", align, width && "truncate")}
                      >
                        <CellContent style={style} text={text}>
                          {col.role === "dimension" ? (
                            <DrillValue
                              field={id}
                              value={v}
                              row={byField}
                              text={text}
                              drill={rowDrill}
                              styled={!!style}
                            />
                          ) : through && !col.masked ? (
                            <ThroughValue
                              through={through}
                              point={{ measure: id, values: dims }}
                              text={text}
                              styled={!!style}
                            />
                          ) : undefined}
                        </CellContent>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <RowPager
        page={page}
        pageSize={pageSize}
        total={result.rows.length}
        more={result.truncated}
        onPage={goToPage}
      />
    </div>
  );
});
