import {
  type BlockContext,
  blockQueries,
  chartData,
  crosstabFormatters,
  type DrillState,
  drillable,
  drillInto,
  pivot,
  tableFields,
} from "@quackui/report";
import {
  type Block,
  type CrosstabBlock,
  isLegacyChartType,
  type ModelDefinition,
  type QueryResult,
  type ReportDefinition,
  type ResultValue,
  type TableColumn,
} from "@quackui/shared";
import { AlertTriangle, Loader2, RotateCw } from "lucide-react";
import { memo, type ReactNode, useContext, useEffect, useMemo, useRef } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { timeAgo } from "@/lib/format";
import { CrosstabView } from "./CrosstabView";
import { Chart } from "./charts/Chart";
import type { ChartSlotMemory } from "./charts/chartPalette";
import { TemplateChart } from "./charts/TemplateChart";
import { resultPeriods, selfConsistent, useViewPeriods } from "./periods";
import { ReportRefreshView } from "./refresh";
import { describeError, type SpecName, useBlockResults } from "./results";
import { type DrillHandler, TableView } from "./TableView";

export const BLOCK_TYPE_LABEL = { table: "Table", chart: "Chart", crosstab: "Crosstab" } as const;

export function blockTitle(block: Block, label: (id: string) => string): string {
  if (block.title) return block.title;
  const fields =
    block.type === "table"
      ? tableFields(block)
      : block.type === "chart"
        ? [...block.measures, ...(block.category ? [block.category] : [])]
        : [...block.measures, ...block.rows];
  return fields.length
    ? fields.slice(0, 3).map(label).join(", ")
    : `New ${BLOCK_TYPE_LABEL[block.type].toLowerCase()}`;
}

function Note({ children }: { children: React.ReactNode }) {
  return <p className="px-3 py-6 text-center text-sm text-stone-500">{children}</p>;
}

/** A block's data: runs its queries and shows the table, chart or crosstab, or why it can't. */
export const BlockBody = memo(function BlockBody({
  modelId,
  model,
  report,
  block,
  answers,
  drill,
  onDrill,
  mode,
  label,
  promptLabel,
  edit,
}: {
  modelId: string;
  model: ModelDefinition;
  report: ReportDefinition;
  block: Block;
  answers?: BlockContext["answers"];
  drill?: DrillState | null;
  onDrill?: (next: DrillState | null) => void;
  mode: "builder" | "viewer";
  label: (id: string) => string;
  promptLabel: (id: string) => string;
  /** The editor's extras: live column settings, header controls, and tagged parts. */
  edit?: BlockEdit;
}) {
  const q = useMemo(
    () => blockQueries(block, report, model, { answers, drill: drill ?? null }),
    [block, report, model, answers, drill],
  );
  const refresh = useContext(ReportRefreshView);
  const override = q.kind === "ready" ? refresh?.blockState(q.specs) : undefined;
  const preview = useBlockResults(
    modelId,
    q.kind === "ready" && !override ? q.specs : null,
    refresh?.scope,
  );
  const loaded = override ?? preview;
  // A result that resolved a period to other dates than the view shows is held back while the
  // whole view is recalculated, so blocks never show different dates side by side.
  const periods = useViewPeriods();
  const found = useMemo(() => resultPeriods(loaded.results), [loaded.results]);
  const agrees =
    !periods || loaded.status !== "success" || (selfConsistent(found) && periods.agrees(found));
  useEffect(() => {
    if (!periods || loaded.status !== "success") return;
    if (agrees) periods.adopt(found);
    else periods.disagree();
  }, [periods, loaded.status, agrees, found]);
  // The last result that agreed stays on screen if recalculation fails (spec: old results stay).
  const lastAgreeing = useRef<typeof loaded | null>(null);
  if (agrees && loaded.status === "success") lastAgreeing.current = loaded;
  const kept = !agrees && periods?.failed ? lastAgreeing.current : null;
  const r = agrees ? loaded : (kept ?? { status: "pending" as const, error: null, results: {} });
  const effective = q.block;
  // Preview fetches may temporarily unmount the plot, but the block's colour identities survive.
  const slotMemory = useRef<ChartSlotMemory["current"]>(undefined);
  const template = block.type === "chart" ? block.chart : null;
  useEffect(() => {
    if (slotMemory.current?.template !== template) slotMemory.current = undefined;
  }, [template]);

  const main = r.results.main;
  const { rowTotals, colTotals, grand } = r.results;
  const blockResults = useMemo(
    () => (main ? { main, rowTotals, colTotals, grand } : null),
    [main, rowTotals, colTotals, grand],
  );
  const drillHandler: DrillHandler | undefined = useMemo(
    () =>
      onDrill
        ? {
            can: (field) => !!drillable(effective, field, model, drill ?? null),
            drill: (field, value, row) =>
              onDrill(drillInto(drill ?? null, effective, field, value, row, model)),
          }
        : undefined,
    [onDrill, effective, model, drill],
  );

  if (q.kind === "incomplete")
    return (
      <Note>
        {mode === "builder"
          ? `Drag fields here: this ${BLOCK_TYPE_LABEL[block.type].toLowerCase()} still needs ${q.needs.join(" and ")}.`
          : "Not set up yet."}
      </Note>
    );
  if (q.kind === "waiting")
    return (
      <Note>
        Answer {q.prompts.map((p) => `“${promptLabel(p)}”`).join(" and ")} to see this block.
      </Note>
    );
  if (q.kind === "invalid") return <Note>{q.message}</Note>;
  if (!agrees && periods?.failed && !kept)
    return (
      <Note>
        This block’s data is for a different day than the rest of the report. Use Refresh Data to
        update the whole report.
      </Note>
    );
  if (r.status === "error") {
    const e = describeError(r.error, label);
    return (
      <div
        role="alert"
        className="flex flex-col items-center gap-2 px-3 py-6 text-center text-sm text-red-700"
      >
        <AlertTriangle className="size-5" />
        <p>{e.message}</p>
        {e.details && (
          <ul className="text-xs">
            {e.details.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
        )}
        {e.modelLink && (
          <Link to={`/models/${modelId}`} className="text-xs underline">
            Open the model
          </Link>
        )}
        {e.retry && !override && (
          <Button size="sm" variant="outline" onClick={preview.refetch}>
            <RotateCw /> Try again
          </Button>
        )}
      </div>
    );
  }
  if (r.status === "pending" || !blockResults)
    return (
      <p className="flex items-center justify-center gap-2 px-3 py-6 text-sm text-stone-400">
        <Loader2 className="size-4 animate-spin" /> Loading…
      </p>
    );

  return (
    <BlockResultView
      block={effective}
      title={blockTitle(block, label)}
      results={blockResults}
      label={label}
      drill={drillHandler}
      edit={edit}
      slotMemory={slotMemory}
      live
    />
  );
});

export type BlockEdit = {
  /** Table column settings newer than the shown data (applied as they change). */
  columns?: TableColumn[];
  /** Crosstab formatting, likewise. */
  measureFormats?: CrosstabBlock["measureFormats"];
  headerExtra?: (field: string) => ReactNode;
  selectChartMeasure?: (field: string) => void;
  contextChartMeasure?: (field: string) => void;
};

/**
 * Draws a block from its query results: a table, chart or crosstab. Pure: it runs nothing, so it
 * serves both live blocks and run snapshots.
 */
export const BlockResultView = memo(function BlockResultView({
  block: effective,
  title,
  results,
  label,
  drill: drillHandler,
  edit,
  slotMemory,
  live = false,
}: {
  block: Block;
  title: string;
  results: Partial<Record<SpecName, QueryResult>> & { main: QueryResult };
  label: (id: string) => string;
  drill?: DrillHandler;
  /** In the editor: parts are tagged for selection and drops. */
  edit?: BlockEdit;
  slotMemory?: ChartSlotMemory;
  live?: boolean;
}) {
  const main = results.main;
  const grid = useMemo(
    () => (effective.type === "crosstab" ? pivot(effective, results) : null),
    [effective, results],
  );
  const formats =
    effective.type === "crosstab"
      ? edit
        ? edit.measureFormats
        : effective.measureFormats
      : undefined;
  const formatKey = JSON.stringify(formats);
  // biome-ignore lint/correctness/useExhaustiveDependencies: formats is in formatKey
  const formatters = useMemo(
    () =>
      grid && effective.type === "crosstab" && formats
        ? crosstabFormatters(effective, main, grid, formats)
        : undefined,
    [grid, effective, main, formatKey],
  );
  const chart = useMemo(
    () =>
      effective.type === "chart" && isLegacyChartType(effective.chart)
        ? chartData(effective, main)
        : null,
    [effective, main],
  );
  let body: React.ReactNode;
  let incomplete = main.truncated;
  let truncatedRows = false;
  if (effective.type === "table") {
    body = (
      <TableView
        block={effective}
        result={main}
        drill={drillHandler}
        columns={edit?.columns}
        headerExtra={edit?.headerExtra}
      />
    );
    truncatedRows = main.truncated;
    incomplete = false;
  } else if (effective.type === "chart" && isLegacyChartType(effective.chart) && chart) {
    const category = effective.category as string;
    body = (
      <Chart
        type={effective.chart}
        data={chart}
        title={title}
        config={effective.chartConfig}
        slotMemory={slotMemory}
        result={main}
        resultRefs={{ category, series: effective.series ?? undefined }}
        parts={
          edit
            ? {
                measures: effective.measures,
                bySeries: !!effective.series,
                selectMeasure: edit.selectChartMeasure,
                contextMeasure: edit.contextChartMeasure,
              }
            : undefined
        }
        drill={
          drillHandler && {
            can: drillHandler.can(category),
            bySeries: !!effective.series,
            // The row carries the series value too, so a drill keeps that hierarchy context.
            onDrill: (value: ResultValue, series: ResultValue | undefined) =>
              drillHandler.drill(
                category,
                value,
                effective.series && series !== undefined
                  ? { [category]: value, [effective.series]: series }
                  : { [category]: value },
              ),
          }
        }
      />
    );
  } else if (effective.type === "chart") {
    body = (
      <TemplateChart
        block={effective}
        result={main}
        title={title}
        drill={drillHandler}
        slotMemory={slotMemory}
        editing={!!edit}
      />
    );
  } else if (effective.type === "crosstab" && grid) {
    incomplete = grid.incomplete;
    body = (
      <>
        <CrosstabView
          block={effective}
          grid={grid}
          label={label}
          drill={drillHandler}
          formatters={formatters}
        />
        {grid.columnsTruncated && (
          <p className="shrink-0 px-3 pt-1 text-xs text-stone-500">
            Showing {grid.colKeys.length} of {grid.totalColumns} column combinations.
          </p>
        )}
      </>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {incomplete && (
        <p
          role="status"
          className="mx-3 mb-2 shrink-0 rounded-md bg-duck-50 px-2 py-1 text-xs text-duck-600"
        >
          Data incomplete: the result hit the row limit. Add filters to see everything.
        </p>
      )}
      <div className="flex min-h-0 flex-1 flex-col">{body}</div>
      {(truncatedRows || grid?.rowsCut || !live) && (
        <p className="shrink-0 px-3 pt-1 pb-1 text-right text-xs text-stone-500">
          {truncatedRows &&
            `Showing the first ${main.rows.length.toLocaleString()} rows${
              effective.type === "table" && effective.limit === undefined ? " (row cap)" : ""
            }`}
          {grid?.rowsCut &&
            `Showing the first ${grid.rowKeys.length.toLocaleString()} of ${grid.totalRows.toLocaleString()} rows${
              grid.colTotal || grid.grand ? "; totals cover all rows" : ""
            }`}
          {!live && (
            <>
              {(truncatedRows || grid?.rowsCut) && " · "}Computed {timeAgo(main.ranAt)}
              {main.cached ? " (cached)" : ""}
            </>
          )}
        </p>
      )}
    </div>
  );
});
