import {
  analyticNotes,
  type BlockContext,
  chartData,
  crosstabFormatters,
  cutByMaxRows,
  cutByServer,
  type DrillState,
  drillable,
  drillInto,
  maskResults,
  pivot,
  type SelectionTerm,
  type TabSections,
  type ThroughPoint,
  tableFields,
} from "@quackui/report";
import {
  type Block,
  type BlockType,
  type ContentBlock,
  type CrosstabBlock,
  type DataBlock,
  isDataBlock,
  isLegacyChartType,
  type ModelDefinition,
  type QueryResult,
  type ReportDefinition,
  type ResultValue,
  type TableColumn,
} from "@quackui/shared";
import { AlertTriangle, Loader2, RotateCw } from "lucide-react";
import { memo, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { timeAgo } from "@/lib/format";
import { type BlockLoad, useBlockLoads } from "./blockViews";
import { CrosstabView } from "./CrosstabView";
import { ContextMenu, type MenuState } from "./canvas/ContextMenu";
import { Chart } from "./charts/Chart";
import type { ChartSlotMemory } from "./charts/chartPalette";
import { TemplateChart } from "./charts/TemplateChart";
import { KpiView } from "./KpiView";
import { describeError, type SpecName } from "./results";
import { type DrillHandler, TableView } from "./TableView";
import { type ThroughHandler, useThroughHandler } from "./through";

/** A block type's name, as menus and headings show it. */
export const BLOCK_TYPE_LABEL: Record<BlockType, string> = {
  table: "Table",
  chart: "Chart",
  crosstab: "Crosstab",
  kpi: "KPI",
  text: "Text",
  image: "Image",
};

/** A block type in running text: "table", "chart", but "KPI". */
export const blockTypeNoun = (type: BlockType): string =>
  type === "kpi" ? "KPI" : BLOCK_TYPE_LABEL[type].toLowerCase();

/** What a text or image block without a title is called: its first words or its description. */
function contentTitle(block: ContentBlock): string {
  const words =
    block.type === "text"
      ? block.markdown
          .trim()
          .split("\n")[0]
          ?.replace(/^#+\s*/, "")
      : block.alt;
  const text = words?.trim();
  if (!text) return BLOCK_TYPE_LABEL[block.type];
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

export function blockTitle(block: Block, label: (id: string) => string): string {
  if (block.title) return block.title;
  if (!isDataBlock(block)) return contentTitle(block);
  const fields =
    block.type === "table"
      ? tableFields(block)
      : block.type === "chart"
        ? [...block.measures, ...(block.category ? [block.category] : [])]
        : block.type === "kpi"
          ? block.measure
            ? [block.measure]
            : []
          : [...block.measures, ...block.rows];
  return fields.length
    ? fields.slice(0, 3).map(label).join(", ")
    : `New ${blockTypeNoun(block.type)}`;
}

/** The heading shown over a block: none over text and images without a title of their own. */
export const blockHeading = (block: Block, label: (id: string) => string): string | null =>
  isDataBlock(block) ? blockTitle(block, label) : (block.title ?? null);

function Note({ children }: { children: React.ReactNode }) {
  return <p className="px-3 py-6 text-center text-sm text-stone-500">{children}</p>;
}

type BlockProps = {
  modelId: string;
  model: ModelDefinition;
  block: DataBlock;
  drill?: DrillState | null;
  onDrill?: (next: DrillState | null) => void;
  /** In Reading: the block's cross-filter selection, used when the block sends one. */
  selection?: BlockSelection;
  mode: "builder" | "viewer";
  label: (id: string) => string;
  promptLabel: (id: string) => string;
  /** The editor's extras: live column settings, header controls, and tagged parts. */
  edit?: BlockEdit;
};

/** A block's cross-filter selection and how to change it (cross-filter D4). */
export type BlockSelection = {
  terms: SelectionTerm[] | undefined;
  /** Selects these values, or clears the selection when they are the selected ones. */
  onSelect: (terms: SelectionTerm[]) => void;
};

/** A block's data: runs its queries and shows the table, chart or crosstab, or why it can't. */
export const BlockBody = memo(function BlockBody({
  report,
  answers,
  ...props
}: BlockProps & { report: ReportDefinition; answers?: BlockContext["answers"] }) {
  const { block, drill } = props;
  const blocks = useMemo(() => [block], [block]);
  const drills = useMemo(() => (drill ? { [block.id]: drill } : undefined), [block.id, drill]);
  const load = useBlockLoads({
    modelId: props.modelId,
    model: props.model,
    report,
    blocks,
    answers,
    drills,
  }).get(block.id) as BlockLoad;
  return <BlockLoadView {...props} load={load} />;
});

/** One section of a sectioned tab, for the blocks in it. */
export type InSection = { sections: TabSections; value: ResultValue | undefined };

/** A block from its loaded state; in a section, that section's share of it. */
export function BlockLoadView({
  modelId,
  model,
  block,
  load,
  drill,
  onDrill,
  selection,
  mode,
  label,
  promptLabel,
  edit,
  section,
}: BlockProps & { load: BlockLoad; section?: InSection }) {
  const { q, state: r } = load;
  const effective = q.block;
  const sectionField = section?.sections.section.field;
  // Preview fetches may temporarily unmount the plot, but the block's colour identities survive.
  const slotMemory = useRef<ChartSlotMemory["current"]>(undefined);
  const template = block.type === "chart" ? block.chart : null;
  useEffect(() => {
    if (slotMemory.current?.template !== template) slotMemory.current = undefined;
  }, [template]);

  const { main, rowTotals, colTotals, grand, comparison } = r.results;
  const value = section?.value ?? null;
  const sections = section?.sections;
  const blockResults = useMemo(() => {
    if (!main) return null;
    if (!sections) return { main, rowTotals, colTotals, grand, comparison };
    const part = sections.results(block.id, value);
    return part?.main ? { ...part, main: part.main } : null;
  }, [main, rowTotals, colTotals, grand, comparison, sections, block.id, value]);
  const scale = useMemo(() => sections?.scale(block.id), [sections, block.id]);
  const through = useThroughHandler({
    block,
    drill,
    main: mode === "viewer" ? blockResults?.main : undefined,
    section:
      sectionField !== undefined && section?.value !== undefined
        ? { field: sectionField, value: section.value }
        : undefined,
    title: blockTitle(block, label),
  });
  const sends = !!selection && !!block.crossFilter;
  const drillHandler: DrillHandler | undefined = useMemo(() => {
    // A block that filters others selects what is clicked instead of drilling into it.
    if (sends && selection) {
      const { terms, onSelect } = selection;
      return {
        can: (field) => field !== sectionField,
        drill: (field, value, row) => {
          if (value === null) return;
          // A chart mark is its category and series values; a cell or header just its own.
          const others =
            effective.type === "chart"
              ? Object.entries(row).flatMap(([id, v]) =>
                  id === field || id === sectionField || v === null
                    ? []
                    : [{ field: id, value: v }],
                )
              : [];
          onSelect([{ field, value }, ...others]);
        },
        selected: (field, value) => !!terms?.some((t) => t.field === field && t.value === value),
      };
    }
    return onDrill
      ? {
          can: (field) => !!drillable(effective, field, model, drill ?? null, sectionField),
          drill: (field, value, row) =>
            onDrill(drillInto(drill ?? null, effective, field, value, row, model)),
        }
      : undefined;
  }, [sends, selection, onDrill, effective, model, drill, sectionField]);
  // Analytic calculations whose dimension the block's query lacks (analytic-calculations D7).
  const notes = useMemo(
    () =>
      // A section placeholder is "ready" without specs (Canvas). Once per block: first section.
      mode === "builder" &&
      q.kind === "ready" &&
      q.specs.main &&
      (!section || section.value === section.sections.values[0])
        ? analyticNotes(q.block, q.specs.main, model, label)
        : [],
    [mode, q, model, label, section],
  );

  if (q.kind === "incomplete")
    return (
      <Note>
        {mode === "builder"
          ? `Drag fields here: this ${blockTypeNoun(block.type)} still needs ${q.needs.join(" and ")}.`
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
  if (load.otherDay)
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
        {e.retry && load.retry && (
          <Button size="sm" variant="outline" onClick={load.retry}>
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

  const view = (
    <BlockResultView
      block={effective}
      title={blockTitle(block, label)}
      results={blockResults}
      label={label}
      drill={drillHandler}
      through={through}
      edit={edit}
      slotMemory={slotMemory}
      scale={scale}
      note={kpiNote(q, label)}
      live
    />
  );
  if (!notes.length) return view;
  // Below the view, clear of a selected chart's role buttons along the top.
  return (
    <>
      {view}
      <ul role="note" aria-label="Calculation notes" className="px-3 pb-2 text-xs text-amber-800">
        {notes.map((n) => (
          <li key={n} className="flex items-start gap-1">
            <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden />
            {n}
          </li>
        ))}
      </ul>
    </>
  );
}

/** Why a KPI shows no comparison, from its queries. */
export function kpiNote(q: BlockLoad["q"], label: (id: string) => string): string | undefined {
  if (q.kind !== "ready" || !q.comparisonProblem || q.block.type !== "kpi" || !q.block.comparison)
    return undefined;
  return q.comparisonProblem === "needs a period"
    ? `The comparison needs a period on ${label(q.block.comparison.field)}.`
    : `The comparison can't move a fixed date filter on ${label(q.block.comparison.field)} back; use a period.`;
}

/** Whether a block has data to show in sections, rather than a reason it can't. */
export const isSectionable = (load: BlockLoad | undefined) =>
  load?.q.kind === "ready" && load.state.status !== "error" && !load.otherDay;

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
  results: raw,
  label,
  drill,
  through,
  edit,
  slotMemory,
  scale,
  note,
  live = false,
}: {
  block: DataBlock;
  title: string;
  results: Partial<Record<SpecName, QueryResult>> & { main: QueryResult };
  label: (id: string) => string;
  drill?: DrillHandler;
  /** Drill-through from cells, marks and KPI values (the report viewer's). */
  through?: ThroughHandler;
  /** In the editor: parts are tagged for selection and drops. */
  edit?: BlockEdit;
  slotMemory?: ChartSlotMemory;
  /** In a section: the block's rows across all sections, which set its colour scales' ends. */
  scale?: QueryResult;
  /** A KPI's note on its comparison. */
  note?: string;
  live?: boolean;
}) {
  const results = useMemo(
    () => maskResults(raw, effective.type === "chart" ? "chart" : "cells"),
    [raw, effective.type],
  );
  const main = results.main;
  // A masked value can't be filtered on, so it is neither drilled, selected nor carried into
  // either; a row only ever carries its dimension values.
  const drillHandler = useMemo(() => {
    if (!drill) return drill;
    const masked = new Set(raw.main.columns.filter((c) => c.masked).map((c) => c.id));
    const dims = new Set(
      raw.main.columns.filter((c) => c.role !== "measure" && !c.masked).map((c) => c.id),
    );
    return {
      ...drill,
      can: (field: string) => !masked.has(field) && drill.can(field),
      drill: (field: string, value: ResultValue, row: Record<string, ResultValue>) =>
        drill.drill(
          field,
          value,
          Object.fromEntries(Object.entries(row).filter(([id]) => dims.has(id))),
        ),
    } satisfies DrillHandler;
  }, [drill, raw]);
  // A mark with both a hierarchy drill and a drill-through asks which; otherwise it does the one.
  const pointer = useRef({ x: 0, y: 0 });
  const [menu, setMenu] = useState<MenuState | null>(null);
  const onMark = useMemo(() => {
    if (!through) return undefined;
    return (point: ThroughPoint, drillTo: (() => void) | undefined) => {
      if (!through.can(point)) return drillTo?.();
      if (!drillTo) return through.open(point);
      setMenu({
        ...pointer.current,
        label: `${title} actions`,
        sections: [
          {
            items: [
              { label: "Drill down", onSelect: drillTo },
              { label: through.label, onSelect: () => through.open(point) },
            ],
          },
        ],
      });
    };
  }, [through, title]);
  const chartMark =
    onMark && effective.type === "chart"
      ? (
          m: { measure: string | null; category: ResultValue; series: ResultValue | undefined },
          drillTo: (() => void) | undefined,
        ) =>
          onMark(
            {
              measure: m.measure,
              values: {
                ...(effective.category ? { [effective.category]: m.category } : {}),
                ...(effective.series && m.series !== undefined
                  ? { [effective.series]: m.series }
                  : {}),
              },
            },
            drillTo,
          )
      : undefined;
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
        ? crosstabFormatters(effective, scale ?? main, scale ? null : grid, formats)
        : undefined,
    [grid, effective, main, scale, formatKey],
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
  // In a section, the block's own Max rows and the server's cap are told apart.
  const sectioned = main.limitedPartitions !== undefined;
  let truncatedRows = sectioned && effective.type !== "crosstab" && cutByMaxRows(effective, main);
  if (effective.type === "table") {
    body = (
      <TableView
        block={effective}
        result={main}
        scale={scale}
        drill={drillHandler}
        through={through}
        columns={edit?.columns}
        headerExtra={edit?.headerExtra}
      />
    );
    if (!sectioned) {
      truncatedRows = main.truncated;
      incomplete = false;
    }
  } else if (
    effective.type === "chart" &&
    (sectioned ? main.truncated : cutByServer(effective, main))
  ) {
    // A chart never draws a result the row cap cut: its marks would be a wrong answer.
    body = <TooMuchData />;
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
        onMark={chartMark}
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
            selects: !!drillHandler.selected,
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
        onMark={onMark}
        slotMemory={slotMemory}
        editing={!!edit}
      />
    );
  } else if (effective.type === "kpi") {
    body = (
      <KpiView block={effective} results={results} label={label} note={note} through={through} />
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
          through={through}
          formatters={formatters}
          columns={main?.columns}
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
    <div
      className="flex h-full min-h-0 flex-1 flex-col"
      onPointerDownCapture={(e) => {
        pointer.current = { x: e.clientX, y: e.clientY };
      }}
    >
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      {incomplete && effective.type !== "chart" && (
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

/** In place of a chart whose result the server's row cap cut. */
export function TooMuchData() {
  return (
    <p role="status" className="m-auto max-w-xs px-3 py-8 text-center text-sm text-stone-500">
      Too much data to draw this chart. Add filters to narrow it.
    </p>
  );
}
