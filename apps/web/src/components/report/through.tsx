/**
 * Drill-through in the report viewer: from a cell, mark or KPI value to the rows behind it, or
 * to another report with the clicked context as filters (drill-through D4, D5).
 */
import {
  type BlockContext,
  type DrillState,
  encodeThrough,
  newBlock,
  reportFieldIndex,
  type ThroughPoint,
  type ThroughRows,
  throughAnchor,
  throughFilters,
  throughPointOk,
  throughRows,
  valueLabel,
} from "@quackui/report";
import {
  type DataBlock,
  type Filter,
  MAX_QUERY_FILTERS,
  type ModelDefinition,
  type QueryResult,
  type ReportDefinition,
  type ResultValue,
} from "@quackui/shared";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Loader2, RotateCw, X } from "lucide-react";
import { createContext, type ReactNode, useContext, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { reportKey } from "./hooks";
import { useReportId } from "./report-id";
import { describeError } from "./results";
import { TableView } from "./TableView";

/** Context filters a report opened by drill-through applies to every block. */
export const ThroughFilters = createContext<Filter[] | undefined>(undefined);

/** What a click opens; set only in the report viewer, so editors, prints and links have none. */
export type DrillThroughEnv = {
  reportId: string;
  modelId: string;
  model: ModelDefinition;
  report: ReportDefinition;
  answers?: BlockContext["answers"];
  label: (id: string) => string;
  /** Shows the detail rows dialog. */
  showRows: (rows: OpenRows) => void;
  /** Opens a report with context filters. */
  openReport: (reportId: string, search: string) => void;
};
export const DrillThroughEnvContext = createContext<DrillThroughEnv | null>(null);

/** A cell, mark or KPI value's drill-through, as the views ask for it. */
export type ThroughHandler = {
  /** What the action is called: "View rows" or "Open Order detail". */
  label: string;
  can: (point: ThroughPoint) => boolean;
  open: (point: ThroughPoint) => void;
};

type OpenRows = { title: string; rows: ThroughRows; label: (id: string) => string };

/** A block's drill-through handler in the viewer, or undefined when it has none. */
export function useThroughHandler({
  block,
  drill,
  main,
  section,
  title,
}: {
  block: DataBlock;
  drill?: DrillState | null;
  main?: QueryResult;
  section?: { field: string; value: ResultValue };
  title: string;
}): ThroughHandler | undefined {
  const env = useContext(DrillThroughEnvContext);
  const through = useContext(ThroughFilters);
  const report = env?.report;
  const model = env?.model;
  const fields = useMemo(
    () => (report && model ? reportFieldIndex(model, report) : null),
    [report, model],
  );
  const targetId =
    block.drillThrough && "report" in block.drillThrough ? block.drillThrough.report : "";
  const target = useQuery({
    queryKey: reportKey(targetId),
    queryFn: () => api.getReport(targetId),
    enabled: !!env && !!targetId,
    retry: false,
    staleTime: 60_000,
  });
  return useMemo(() => {
    const dt = block.drillThrough;
    if (!env || !fields || !dt || !main) return undefined;
    const ctx = {
      answers: env.answers,
      drill: drill ?? null,
      ...(through ? { through } : {}),
      ...(section ? { section } : {}),
      resolvedPeriods: main.resolvedPeriods,
    };
    // The section's value goes into the context too, so it must be matchable as well.
    const withSection = (point: ThroughPoint) =>
      section ? { [section.field]: section.value, ...point.values } : point.values;
    const canRows = (point: ThroughPoint) =>
      !!throughAnchor(block, point.measure, fields) &&
      throughPointOk(withSection(point), main.columns);
    if ("columns" in dt)
      return {
        label: "View rows",
        can: canRows,
        open: (point) =>
          env.showRows({
            title,
            label: env.label,
            rows: throughRows(block, env.report, env.model, fields, ctx, point),
          }),
      };
    const name = target.data?.name;
    // More context than a target can read would open it unfiltered: not offered.
    const contextOf = (point: ThroughPoint) => {
      const filters = throughFilters(block, env.report, fields, ctx, point);
      return filters && filters.length <= MAX_QUERY_FILTERS ? filters : null;
    };
    return {
      label: name ? `Open ${name}` : "Open report",
      can: (point) => canRows(point) && !!contextOf(point),
      open: (point) => {
        const filters = contextOf(point);
        if (!filters) return;
        env.openReport(dt.report, `?through=${encodeThrough({ from: env.reportId, filters })}`);
      },
    };
  }, [block, env, fields, main, drill, through, section, title, target.data]);
}

/** A measure value that opens its drill-through, or plain text when it can't. */
export function ThroughValue({
  through,
  point,
  text,
  children,
  styled = false,
}: {
  through?: ThroughHandler;
  point: ThroughPoint;
  text: string;
  children?: ReactNode;
  styled?: boolean;
}) {
  if (!through || text === "" || !through.can(point)) return <>{children ?? text}</>;
  return (
    <button
      type="button"
      data-through=""
      onClick={() => through.open(point)}
      className={
        styled
          ? "cursor-pointer text-inherit hover:underline hover:decoration-duck-400 hover:decoration-2 hover:underline-offset-2"
          : "cursor-pointer hover:underline hover:decoration-duck-400 hover:decoration-2 hover:underline-offset-2"
      }
      title={`${through.label}: ${text}`}
    >
      {children ?? text}
    </button>
  );
}

/** Provides the viewer's drill-through and shows its detail rows dialog. */
export function DrillThroughProvider({
  value,
  children,
}: {
  value: Omit<DrillThroughEnv, "showRows">;
  children: ReactNode;
}) {
  const [open, setOpen] = useState<OpenRows | null>(null);
  const env = useMemo(() => ({ ...value, showRows: setOpen }), [value]);
  return (
    <DrillThroughEnvContext.Provider value={env}>
      {children}
      {open && (
        <DetailRowsDialog modelId={value.modelId} open={open} onClose={() => setOpen(null)} />
      )}
    </DrillThroughEnvContext.Provider>
  );
}

const filterText = (f: Filter, label: (id: string) => string) => {
  const name = label(f.field);
  const values = (f.values ?? []).map((v) => valueLabel(v));
  switch (f.op) {
    case "is_null":
      return `${name}: (empty)`;
    case "eq":
      return `${name}: ${values[0]}`;
    case "between":
      return `${name}: ${values[0]} to ${values[1]}`;
    default:
      return `${name} ${f.op.replaceAll("_", " ")} ${values.join(", ")}`.trim();
  }
};

/** The rows behind a value: its context, the rows, and why some are missing. */
export function DetailRowsDialog({
  modelId,
  open,
  onClose,
}: {
  modelId: string;
  open: OpenRows;
  onClose: () => void;
}) {
  const { rows, label, title } = open;
  const spec = rows.kind === "ready" ? rows.spec : null;
  const reportId = useReportId();
  const q = useQuery({
    queryKey: ["detailRows", modelId, spec],
    queryFn: ({ signal }) =>
      api.runQuery(modelId, spec as NonNullable<typeof spec>, {
        signal,
        ...(reportId ? { reportId } : {}),
      }),
    enabled: !!spec,
    retry: false,
  });
  const result = q.data;
  const table = useMemo(() => {
    if (!result) return null;
    const draft = newBlock("table", "detail", { x: 0, y: 0, w: 1, h: 1 }, "detail");
    return { ...draft, columns: result.columns.map(({ id }) => ({ field: id })), pageSize: 100 };
  }, [result]);
  const error = q.error ? describeError(q.error, label) : null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`${title}: rows`} wide>
      {rows.kind === "unavailable" ? (
        <p className="text-fg-3">{rows.message}.</p>
      ) : (
        <div data-detail-rows="" className="flex min-h-0 flex-col gap-3">
          <p className="text-fg-3">
            Rows of <span className="font-medium text-fg">{rows.table}</span>
          </p>
          {rows.filters.length > 0 && (
            <ul aria-label="Context" className="flex flex-wrap gap-1.5">
              {rows.filters.map((f) => (
                <li
                  key={JSON.stringify(f)}
                  className="border border-line bg-canvas px-2 py-0.5 text-xs text-fg-2"
                >
                  {filterText(f, label)}
                </li>
              ))}
            </ul>
          )}
          {rows.dropped.length > 0 && (
            <p role="note" className="text-xs text-warn-fg">
              Not shown for these rows: {rows.dropped.map(label).join(", ")}.
            </p>
          )}
          {error ? (
            <div role="alert" className="flex flex-col items-start gap-2 text-red-700">
              <p className="flex items-center gap-2">
                <AlertTriangle className="size-4" /> {error.message}
              </p>
              {error.details && (
                <ul className="text-xs">
                  {error.details.map((d) => (
                    <li key={d}>{d}</li>
                  ))}
                </ul>
              )}
              <Button size="sm" variant="outline" onClick={() => void q.refetch()}>
                <RotateCw /> Try again
              </Button>
            </div>
          ) : !result || !table ? (
            <p className="flex items-center gap-2 py-6 text-fg-3">
              <Loader2 className="size-4 animate-spin" /> Loading rows…
            </p>
          ) : (
            <>
              <div className="flex max-h-[60vh] min-h-0 flex-col border border-line">
                <TableView block={table} result={result} />
              </div>
              <p className="text-xs text-fg-3" role="status">
                {result.truncated
                  ? `Showing the first ${result.rows.length.toLocaleString()} rows`
                  : `${result.rows.length.toLocaleString()} ${result.rows.length === 1 ? "row" : "rows"}`}
              </p>
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** Says a report was opened with drill-through context, and clears it. */
export function ThroughBanner({
  filters,
  skipped,
  label,
  onClear,
}: {
  filters: Filter[];
  skipped: string[];
  label: (id: string) => string;
  onClear: () => void;
}) {
  return (
    <div
      role="status"
      data-through-banner=""
      className="flex flex-wrap items-center gap-2 border border-info bg-info-bg px-3 py-2 text-xs text-fg-2"
    >
      <span className="font-medium text-fg">Filtered by drill-through:</span>
      {filters.map((f) => (
        <span key={JSON.stringify(f)} className="border border-line bg-surface px-1.5 py-0.5">
          {filterText(f, label)}
        </span>
      ))}
      {skipped.length > 0 && (
        <span className="text-warn-fg">
          Not applied: {[...new Set(skipped)].map(label).join(", ")}.
        </span>
      )}
      <span className="flex-1" />
      <Button size="sm" variant="ghost" onClick={onClear}>
        <X /> Clear
      </Button>
    </div>
  );
}
