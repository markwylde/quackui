import { calculationClosure } from "@quackui/formula";
import {
  CHART_TEMPLATES,
  type DataBlock,
  type Filter,
  isLegacyChartType,
  MAX_QUERY_FILTERS,
  type ModelDefinition,
  type PromptAnswer,
  type QuerySpec,
  type ReportDefinition,
  type Sort,
} from "@quackui/shared";
import { chartRoleFields, chartRoleProblems } from "./chart-roles.ts";
import { applyDrill, type DrillState, drillFilters } from "./drill.ts";
import { type FieldIndex, readiness, reportFieldIndex, tableFields } from "./fields.ts";

export type BlockContext = {
  /** Prompt answers by report filter id: values, null = cleared, undefined = unanswered. */
  answers?: Record<string, PromptAnswer | undefined>;
  drill?: DrillState | null;
  /** Zone for period filters; a scheduled run passes the schedule's. Default: the report's. */
  timeZone?: string;
};

export type BlockSpecs = {
  main: QuerySpec;
  rowTotals?: QuerySpec;
  colTotals?: QuerySpec;
  grand?: QuerySpec;
};

export type BlockQueries =
  | { kind: "ready"; block: DataBlock; specs: BlockSpecs }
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
  const filters = [...rf, ...block.filters.map(strip), ...drillFilters(ctx.drill ?? null)];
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
  ): QuerySpec =>
    withCalculations(
      {
        dimensions,
        measures,
        filters,
        sort,
        ...(limit !== undefined ? { limit } : {}),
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
        return {
          kind: "ready",
          block,
          specs: { main: spec(dimensions, measures, sort, block.limit) },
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
        specs: { main: spec(dims, block.measures, sort, block.limit) },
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
  }
}
