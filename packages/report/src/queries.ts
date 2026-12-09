import { calculationClosure } from "@quackui/formula";
import {
  CHART_TEMPLATES,
  type DataBlock,
  type Filter,
  type Fold,
  isLegacyChartType,
  MAX_QUERY_FILTERS,
  type ModelDefinition,
  type PromptAnswer,
  type QuerySpec,
  type ReportDefinition,
  refKey,
  type Sort,
  shiftedToken,
} from "@quackui/shared";
import { chartRoleFields, chartRoleProblems } from "./chart-roles.ts";
import { applyDrill, type DrillState, drillFilters } from "./drill.ts";
import {
  blockFields,
  type FieldIndex,
  readiness,
  reportFieldIndex,
  tableFields,
} from "./fields.ts";
import { chartFolds } from "./folds.ts";
import { reachableTables } from "./reach.ts";

export type BlockContext = {
  /** Prompt answers by report filter id: values, null = cleared, undefined = unanswered. */
  answers?: Record<string, PromptAnswer | undefined>;
  drill?: DrillState | null;
  /** Zone for period filters; a scheduled run passes the schedule's. Default: the report's. */
  timeZone?: string;
  /** Context filters from a drill-through into this report, on every data block. */
  through?: Filter[];
};

export type BlockSpecs = {
  main: QuerySpec;
  rowTotals?: QuerySpec;
  colTotals?: QuerySpec;
  grand?: QuerySpec;
  /** A KPI's value over the earlier period (kpi-tiles D2). */
  comparison?: QuerySpec;
};

export type BlockQueries =
  | {
      kind: "ready";
      block: DataBlock;
      specs: BlockSpecs;
      /** Drill-through context fields that didn't fit the block's filter limit. */
      throughSkipped?: string[];
      /** Why a KPI shows no comparison although it asks for one. */
      comparisonProblem?: string;
    }
  | { kind: "incomplete"; block: DataBlock; needs: string[] }
  | { kind: "waiting"; block: DataBlock; prompts: string[] }
  | { kind: "invalid"; block: DataBlock; message: string };

const strip = (f: Filter): Filter => ({
  field: f.field,
  op: f.op,
  ...(f.values ? { values: f.values } : {}),
  ...(f.ignoreCase ? { ignoreCase: true } : {}),
});

/** The report filters in effect: plain filters, and one filter per answered or defaulted prompt. */
export function reportFilters(
  report: ReportDefinition,
  answers: BlockContext["answers"] = {},
): { filters: Filter[]; waiting: string[] } {
  const filters: Filter[] = [];
  const waiting: string[] = [];
  for (const f of report.filters) {
    if (!f.prompt) {
      filters.push(strip(f));
      continue;
    }
    const answer = answers[f.id];
    if (answer === null && !f.prompt.required) continue;
    if (answer && answer.length > 0) filters.push(strip({ ...f, values: answer }));
    else if (f.values && f.values.length > 0) filters.push(strip(f));
    else if (f.prompt.required) waiting.push(f.id);
  }
  return { filters, waiting };
}

/**
 * The report calculations, with their dependencies, that a query's fields, filters and sorts
 * use (design D5). Every query builder goes through this so each spec carries what it needs.
 */
export function withCalculations(
  spec: QuerySpec,
  report: Pick<ReportDefinition, "calculations">,
): QuerySpec {
  const ids = [
    ...spec.dimensions,
    ...spec.measures,
    ...spec.filters.map((f) => f.field),
    ...spec.sort.map((s) => s.field),
    ...(spec.partition ? [spec.partition] : []),
  ];
  const calculations = calculationClosure(ids, report.calculations ?? []);
  return calculations.length ? { ...spec, calculations } : spec;
}

function split(ids: string[], fields: FieldIndex) {
  return {
    dimensions: ids.filter((id) => fields.get(id)?.role !== "measure"),
    measures: ids.filter((id) => fields.get(id)?.role === "measure"),
  };
}

/** Turns a block of a report into the query specs it needs, after prompts and drill. */
export function blockQueries(
  original: DataBlock,
  report: ReportDefinition,
  model: ModelDefinition,
  ctx: BlockContext = {},
): BlockQueries {
  const out = buildBlockQueries(original, report, model, ctx);
  if (out.kind !== "ready" || !ctx.through?.length) return out;
  const { skipped } = throughFor(original, report, reportFieldIndex(model, report), model, ctx);
  return skipped.length ? { ...out, throughSkipped: skipped } : out;
}

/** Tables every one of the block's model measures can reach; null when that can't be told. */
function blockReach(block: DataBlock, model: ModelDefinition, fields: FieldIndex) {
  let out: Set<string> | null = null;
  for (const id of blockFields(block)) {
    const info = fields.get(id);
    if (info?.role !== "measure") continue;
    if (info.calculation || info.dimension) return null;
    const reach = reachableTables(model, info.base.table);
    const prev: Set<string> | null = out;
    out = prev ? new Set([...prev].filter((k: string) => reach.has(k))) : reach;
  }
  return out;
}

/**
 * The drill-through context filters a block takes: those on fields its measures reach, while
 * they fit beside its own filters (a KPI's comparison period keeps its place). The rest are
 * skipped and named.
 */
function throughFor(
  original: DataBlock,
  report: ReportDefinition,
  fields: FieldIndex,
  model: ModelDefinition,
  ctx: BlockContext,
): { used: Filter[]; skipped: string[] } {
  const through = (ctx.through ?? []).map(strip);
  if (!through.length) return { used: [], skipped: [] };
  const { filters: rf } = reportFilters(report, ctx.answers);
  const own =
    rf.length +
    original.filters.length +
    drillFilters(ctx.drill ?? null).length +
    (original.type === "kpi" && original.comparison?.period ? 1 : 0);
  const room = Math.max(0, MAX_QUERY_FILTERS - own);
  const reach = blockReach(original, model, fields);
  const used: Filter[] = [];
  const skipped: string[] = [];
  for (const f of through) {
    const info = fields.get(f.field);
    const table = info?.role === "dimension" && !info.calculation ? info.item.table : null;
    if ((reach && table && !reach.has(refKey(table))) || used.length >= room) skipped.push(f.field);
    else used.push(f);
  }
  return { used, skipped };
}

function buildBlockQueries(
  original: DataBlock,
  report: ReportDefinition,
  model: ModelDefinition,
  ctx: BlockContext,
): BlockQueries {
  if (original.type === "chart" && original.unavailableChart)
    return {
      kind: "invalid",
      block: original,
      message: "This chart requires a compatible version of QuackUI.",
    };
  const block = applyDrill(original, ctx.drill ?? null, model);
  const fields = reportFieldIndex(model, report);
  const needs = readiness(block);
  if (needs.length) return { kind: "incomplete", block, needs };
  const { filters: rf, waiting } = reportFilters(report, ctx.answers);
  if (waiting.length) return { kind: "waiting", block, prompts: waiting };
  const own = [...rf, ...block.filters.map(strip), ...drillFilters(ctx.drill ?? null)];
  // Drill-through context fills what room is left rather than failing the block.
  const filters = [...own, ...throughFor(original, report, fields, model, ctx).used];
  if (filters.length > MAX_QUERY_FILTERS)
    return {
      kind: "invalid",
      block,
      message: `This block would need ${filters.length} filters; the limit is ${MAX_QUERY_FILTERS}`,
    };
  const partition = report.tabs.find((t) => t.id === original.tabId)?.section?.field;
  const timeZone = ctx.timeZone ?? report.timeZone;
  const spec = (
    dimensions: string[],
    measures: string[],
    sort: Sort[],
    limit?: number,
    only: Filter[] = filters,
    folds: Fold[] = [],
  ): QuerySpec =>
    withCalculations(
      {
        dimensions,
        measures,
        filters: only,
        sort,
        ...(limit !== undefined ? { limit } : {}),
        ...(folds.length ? { folds } : {}),
        ...(partition ? { partition } : {}),
        ...(timeZone ? { timeZone } : {}),
      },
      report,
    );

  switch (block.type) {
    case "table": {
      const { dimensions, measures } = split(tableFields(block), fields);
      return {
        kind: "ready",
        block,
        specs: { main: spec(dimensions, measures, block.sort, block.limit) },
      };
    }
    case "chart": {
      if (!isLegacyChartType(block.chart)) {
        const fieldProblems = chartRoleProblems(block, fields);
        if (fieldProblems.length)
          return {
            kind: "invalid",
            block,
            message: fieldProblems.map((p) => p.message).join(". "),
          };
        const template = CHART_TEMPLATES[block.chart];
        const refs = [
          ...new Set(template.roles.flatMap((role) => chartRoleFields(block, role.id))),
        ];
        const { dimensions, measures } = split(refs, fields);
        const sort: Sort[] = block.sort.length
          ? block.sort
          : dimensions.map((field) => ({ field, dir: "asc" }));
        // A chart never cuts its data: category charts fold past Max categories into "Other";
        // the others draw everything (charts-cut-off-data).
        const folds = chartFolds(block, partition).filter((f) => dimensions.includes(f.field));
        return {
          kind: "ready",
          block,
          specs: { main: spec(dimensions, measures, sort, undefined, filters, folds) },
        };
      }
      const category = block.category as string;
      const dims = block.series ? [category, block.series] : [category];
      const sort: Sort[] = block.sort.length
        ? block.sort
        : block.chart === "pie"
          ? [{ field: block.measures[0] as string, dir: "desc" }]
          : [{ field: category, dir: "asc" }];
      return {
        kind: "ready",
        block,
        specs: {
          main: spec(dims, block.measures, sort, undefined, filters, chartFolds(block, partition)),
        },
      };
    }
    case "crosstab": {
      const sort: Sort[] = block.sort.length
        ? block.sort
        : [...block.rows, ...block.columns].map((field) => ({ field, dir: "asc" as const }));
      const specs: BlockSpecs = {
        main: spec([...block.rows, ...block.columns], block.measures, sort),
      };
      if (block.totals.rows && block.columns.length)
        specs.rowTotals = spec(block.rows, block.measures, []);
      if (block.totals.columns && block.columns.length)
        specs.colTotals = spec(block.columns, block.measures, []);
      if (block.totals.grand || (block.totals.columns && !block.columns.length))
        specs.grand = spec([], block.measures, []);
      return { kind: "ready", block, specs };
    }
    case "kpi":
      return kpiQueries(block, filters, spec);
  }
}

type SpecFn = (
  dimensions: string[],
  measures: string[],
  sort: Sort[],
  limit?: number,
  only?: Filter[],
) => QuerySpec;

/**
 * A KPI's specs: its value (and target measure) over the current period, and its value over the
 * earlier period, with every period filter on the comparison field shifted back (kpi-tiles D2).
 */
function kpiQueries(
  block: Extract<DataBlock, { type: "kpi" }>,
  filters: Filter[],
  spec: SpecFn,
): BlockQueries {
  const measure = block.measure as string;
  const target = block.target?.kind === "measure" ? [block.target.field] : [];
  const cmp = block.comparison;
  const current: Filter[] = cmp?.period
    ? [...filters, { field: cmp.field, op: "in_period", values: [cmp.period] }]
    : filters;
  if (current.length > MAX_QUERY_FILTERS)
    return {
      kind: "invalid",
      block,
      message: `This block would need ${current.length} filters; the limit is ${MAX_QUERY_FILTERS}`,
    };
  const measures = [...new Set([measure, ...target])];
  const specs: BlockSpecs = { main: spec([], measures, [], undefined, current) };
  if (!cmp) return { kind: "ready", block, specs };
  const shift = cmp.against === "year" ? "yearago" : "prior";
  // A fixed date filter (between, on or after…) on the field can't move back with the period.
  if (current.some((f) => f.field === cmp.field && f.op !== "in_period"))
    return { kind: "ready", block, specs, comparisonProblem: "can't shift a fixed date filter" };
  let shifted = 0;
  const earlier = current.map((f): Filter => {
    if (f.field !== cmp.field || f.op !== "in_period" || typeof f.values?.[0] !== "string")
      return f;
    shifted++;
    return { ...f, values: [shiftedToken(f.values[0], shift)] };
  });
  if (!shifted)
    return {
      kind: "ready",
      block,
      specs,
      comparisonProblem: "needs a period",
    };
  specs.comparison = spec([], measures, [], undefined, earlier);
  return { kind: "ready", block, specs };
}
