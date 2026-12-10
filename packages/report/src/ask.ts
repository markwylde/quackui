/**
 * Ask your data (ask-your-data D2): the provider's plan → an ordinary one-block report, and the
 * words shown for it. Pure: the API validates and repairs with these, the web only displays.
 */
import { mapRefs, toLabels } from "@quackui/formula";
import {
  ASK_CALC_REF,
  type AskPlan,
  blockTypeName,
  type Calculation,
  type DataBlock,
  DEFAULT_TAB,
  DEFAULT_TABLE_LIMIT,
  type Filter,
  type Interpretation,
  isDataBlock,
  MAX_ASK_CALCULATIONS,
  type ModelDefinition,
  newCalculationId,
  REPORT_CALC_PREFIX,
  type ReportDefinition,
  ReportDefinitionSchema,
  type ReportFilter,
  type ReportProblem,
  refKey,
} from "@quackui/shared";
import { filterText } from "./describe.ts";
import { newBlock } from "./edit.ts";
import { blockFields, type MeasureKinds, reportFieldIndex } from "./fields.ts";
import { placeNew } from "./layout.ts";
import { blockQueries } from "./queries.ts";
import { validateReport } from "./validate.ts";

const BLOCK_ID = "answer";

/**
 * Calculations that use a field of `seeds`, directly or through each other (as
 * `dependentCalculations` in @quackui/query): one whose formula can't be read counts as using it.
 */
function dependents(calcs: readonly Calculation[], seeds: ReadonlySet<string>): Set<string> {
  const base = (id: string) => [id, id.includes("~") ? id.slice(0, id.lastIndexOf("~")) : id];
  const refs = calcs.map((c) => {
    const ids: string[] = [];
    const read = mapRefs(c.formula, (id) => {
      ids.push(id);
      return null;
    });
    return [c.id, read === null ? null : ids] as const;
  });
  const out = new Set<string>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const [id, ids] of refs) {
      if (out.has(id)) continue;
      if (ids !== null && !ids.some((r) => base(r).some((x) => seeds.has(x) || out.has(x))))
        continue;
      out.add(id);
      grew = true;
    }
  }
  return out;
}

/**
 * The model without the fields in `withheld` (hidden or masked from the asker, and anything
 * depending on them): all the provider sees, and what plans are validated against.
 */
export function askModel(def: ModelDefinition, withheld: ReadonlySet<string>): ModelDefinition {
  if (!withheld.size) return def;
  const out = new Set([...withheld, ...dependents(def.calculations ?? [], withheld)]);
  const keep = <T extends { id: string }>(items: T[]) => items.filter((i) => !out.has(i.id));
  return {
    ...def,
    dimensions: keep(def.dimensions),
    measures: keep(def.measures),
    hierarchies: def.hierarchies
      .map((h) => ({ ...h, levels: h.levels.filter((l) => !out.has(l)) }))
      .filter((h) => h.levels.length >= 2),
    ...(def.calculations ? { calculations: keep(def.calculations) } : {}),
  };
}

/** The model as text for the provider: tables, then every field with what it needs to choose. */
export function askCatalog(
  model: ModelDefinition,
  info: { name: string; description?: string | null; kinds?: MeasureKinds },
) {
  const fields = reportFieldIndex(model, {}, info.kinds);
  const tables = new Map(model.tables.map((t) => [refKey(t.ref), t]));
  const tableOf = (ref: Parameters<typeof refKey>[0] | undefined) =>
    (ref && tables.get(refKey(ref))?.label) || undefined;
  const lines: string[] = [`Model: ${info.name}`];
  if (info.description) lines.push(`Description: ${info.description}`);
  lines.push("", "Tables:");
  for (const t of model.tables.filter((x) => x.role !== "ignored"))
    lines.push(`- ${t.label} (${t.role})${t.description ? `: ${t.description}` : ""}`);
  lines.push("", "Fields (id | label | role | kind | table | folder | aggregation):");
  const row = (cells: (string | undefined)[]) => `- ${cells.map((c) => c ?? "").join(" | ")}`;
  for (const d of model.dimensions)
    lines.push(row([d.id, d.label, "dimension", d.kind, tableOf(d.table), d.folder]));
  for (const m of model.measures)
    lines.push(
      row([
        m.id,
        m.label,
        "measure",
        fields.get(m.id)?.kind,
        tableOf(m.table),
        m.folder,
        m.aggregation,
      ]),
    );
  for (const c of model.calculations ?? []) {
    const f = fields.get(c.id);
    if (!f) continue; // a calculation that doesn't check out can't be used
    lines.push(row([c.id, c.label, c.role, f.kind, "calculation", c.folder, undefined]));
  }
  return lines.join("\n");
}

const problem = (code: string, message: string, itemId?: string): ReportProblem => ({
  code,
  message,
  blockId: BLOCK_ID,
  ...(itemId ? { itemId } : {}),
});

/** A calculation label's longest (CalculationSchema). */
const MAX_LABEL = 200;

/** One label per calculation, distinct from every reserved label (case-insensitive). */
function freeLabel(label: string, taken: Set<string>): string {
  let out = label;
  for (let n = 2; taken.has(out.toLowerCase()); n++) {
    const suffix = ` (${n})`;
    out = `${label.slice(0, MAX_LABEL - suffix.length).trimEnd()}${suffix}`;
  }
  taken.add(out.toLowerCase());
  return out;
}

/** A plan calculation as the report has it: its id and label, and the key and label it was asked by. */
export type PlanCalculation = { id: string; label: string; key: string; asked: string };

export type PlanResult = {
  definition: ReportDefinition;
  problems: ReportProblem[];
  calculations: PlanCalculation[];
};

/**
 * Turns a plan into a report definition and everything wrong with it. `reservedLabels` are labels
 * a calculation may not take (the full model's, withheld fields included); they never appear in
 * problems, only in the renamed label.
 */
export function planToDefinition(
  plan: AskPlan,
  model: ModelDefinition,
  opts: { reservedLabels?: Iterable<string>; kinds?: MeasureKinds } = {},
): PlanResult {
  const problems: ReportProblem[] = [];

  // Calculations: fresh `rc:` ids, labels clear of every reserved one, `calc:<key>` rewritten.
  if (plan.calculations.length > MAX_ASK_CALCULATIONS)
    problems.push(
      problem(
        "too_many_calculations",
        `Use at most ${MAX_ASK_CALCULATIONS} calculations; the plan has ${plan.calculations.length}`,
      ),
    );
  const takenLabels = new Set(
    [
      ...(opts.reservedLabels ?? []),
      ...model.dimensions.map((d) => d.label),
      ...model.measures.map((m) => m.label),
      ...(model.calculations ?? []).map((c) => c.label),
    ].map((l) => l.toLowerCase()),
  );
  const takenIds = new Set<string>([
    ...model.dimensions.map((d) => d.id),
    ...model.measures.map((m) => m.id),
    ...(model.calculations ?? []).map((c) => c.id),
  ]);
  const keyIds = new Map<string, string>();
  const labelled = plan.calculations.map((c) => {
    const label = freeLabel(c.label, takenLabels);
    const id = newCalculationId(REPORT_CALC_PREFIX, label, takenIds);
    takenIds.add(id);
    if (keyIds.has(c.key))
      problems.push(problem("duplicate_calculation", `Two calculations share the key "${c.key}"`));
    keyIds.set(c.key, id);
    return { ...c, id, label, asked: c.label };
  });
  const names: PlanCalculation[] = labelled.map((c) => ({
    id: c.id,
    label: c.label,
    key: c.key,
    asked: c.asked,
  }));
  const ref = (id: string) =>
    id.startsWith(ASK_CALC_REF) ? (keyIds.get(id.slice(ASK_CALC_REF.length)) ?? id) : id;
  const calculations: Calculation[] = labelled.map((c) => ({
    id: c.id,
    label: c.label,
    role: c.role,
    formula:
      mapRefs(c.formula, (inner) => (inner.startsWith(ASK_CALC_REF) ? ref(inner) : null)) ??
      c.formula,
  }));

  const rows = plan.rows.map(ref);
  const columns = plan.columns.map(ref);
  const measures = plan.measures.map(ref);
  const sort = plan.sort.map((s) => ({ field: ref(s.field), dir: s.dir }));
  const fields = reportFieldIndex(model, { calculations }, opts.kinds);

  // Dimension filters (and unknown fields, so validation names them) are report filters.
  const reportFilters: ReportFilter[] = [];
  const blockFilters: Filter[] = [];
  for (const f of plan.filters) {
    const filter: Filter = {
      field: ref(f.field),
      op: f.op,
      ...(f.values.length || (f.op !== "is_null" && f.op !== "not_null")
        ? { values: f.values }
        : {}),
      ...(f.ignoreCase ? { ignoreCase: true } : {}),
    };
    if (fields.get(filter.field)?.role === "measure") blockFilters.push(filter);
    else reportFilters.push({ ...filter, id: `f${reportFilters.length + 1}` });
  }

  const type = plan.visual;
  const layout = placeNew([], type, "free", true);
  const base = newBlock(type, BLOCK_ID, layout, DEFAULT_TAB.id);
  const title = plan.title.trim();
  const common = { ...(title ? { title } : {}), filters: blockFilters, sort };
  const fit = (what: string, ok: boolean, message: string) => {
    if (!ok) problems.push(problem("visual_fields", message, what));
  };
  let block: DataBlock;
  switch (base.type) {
    case "table":
      fit(
        "columns",
        columns.length === 0,
        "A table has no column dimensions: put dimensions in rows",
      );
      block = {
        ...base,
        ...common,
        columns: [...rows, ...measures].map((field) => ({ field })),
        limit: plan.limit ?? DEFAULT_TABLE_LIMIT,
      };
      break;
    case "chart": {
      const chart = plan.chart ?? "column";
      fit(
        "rows",
        rows.length <= 1,
        `A ${chart} chart takes one category; the plan has ${rows.length}`,
      );
      fit("columns", columns.length <= 1, `A ${chart} chart takes at most one series`);
      block = {
        ...base,
        ...common,
        chart,
        category: rows[0] ?? null,
        series: columns[0] ?? null,
        measures,
        ...(plan.limit ? { limit: plan.limit } : {}),
      };
      break;
    }
    case "crosstab":
      block = {
        ...base,
        ...common,
        rows,
        columns,
        measures,
        ...(plan.limit ? { limit: plan.limit } : {}),
      };
      break;
    case "kpi":
      fit("measures", measures.length <= 1, "A KPI shows one measure");
      fit("rows", rows.length + columns.length === 0, "A KPI takes no dimensions");
      fit("limit", plan.limit === undefined, "A KPI takes no limit");
      block = { ...base, ...common, measure: measures[0] ?? null };
      break;
    default:
      throw new Error("Not a data block");
  }

  const definition: ReportDefinition = {
    filters: reportFilters,
    layout: { mode: "free", snap: true },
    tabs: [{ ...DEFAULT_TAB }],
    blocks: [block],
    ...(calculations.length ? { calculations } : {}),
  };

  const shape = ReportDefinitionSchema.safeParse(definition);
  if (!shape.success) {
    for (const issue of shape.error.issues.slice(0, 10))
      problems.push(problem("invalid_shape", `${issue.path.join(".")}: ${issue.message}`));
    return { definition, problems, calculations: names };
  }
  problems.push(...validateReport(definition, model, opts.kinds));
  if (problems.length) return { definition, problems, calculations: names };
  const queries = blockQueries(block, definition, model);
  if (queries.kind === "incomplete")
    problems.push(
      problem(
        "incomplete",
        `The ${blockTypeName(block.type).toLowerCase()} needs ${queries.needs.join(" and ")}`,
      ),
    );
  else if (queries.kind === "invalid") problems.push(problem("invalid_block", queries.message));
  return { definition, problems, calculations: names };
}

const VISUAL: Record<string, string> = {
  column: "Column chart",
  bar: "Bar chart",
  line: "Line chart",
  pie: "Pie chart",
};

/** What an answer chose, in words, with field labels in place of ids. */
export function describePlan(
  definition: ReportDefinition,
  model: ModelDefinition,
  kinds?: MeasureKinds,
): Interpretation {
  const index = reportFieldIndex(model, definition, kinds);
  const label = (id: string) => index.get(id)?.label ?? id;
  const block = definition.blocks.find(isDataBlock);
  const visual = !block
    ? ""
    : block.type === "chart"
      ? (VISUAL[block.chart] ?? "Chart")
      : blockTypeName(block.type);
  const fields = (block ? blockFields(block) : []).map((id) => ({
    id,
    label: label(id),
    role: index.get(id)?.role ?? ("dimension" as const),
  }));
  const named = [...index.values()].map((f) => ({ id: f.id, label: f.label }));
  return {
    visual,
    fields,
    filters: [...definition.filters, ...(block?.filters ?? [])].map((f) => filterText(f, label)),
    calculations: (definition.calculations ?? []).map((c) => ({
      id: c.id,
      label: c.label,
      role: c.role,
      formula: toLabels(c.formula, named),
    })),
  };
}

/** Problems as the lines sent back to the provider in a repair request. */
/**
 * Problems as text for the provider, in the plan's own terms: a calculation is named by the key
 * and label the plan gave it, so a label renamed to avoid a withheld field's is never shown.
 */
export function repairText(
  problems: readonly ReportProblem[],
  calculations: readonly PlanCalculation[] = [],
): string {
  const own = (text: string) =>
    calculations.reduce(
      (t, c) =>
        t.split(c.id).join(`${ASK_CALC_REF}${c.key}`).split(`"${c.label}"`).join(`"${c.asked}"`),
      text,
    );
  return problems
    .map((p) => `- ${own(p.message)}${p.itemId ? ` (${own(p.itemId)})` : ""}`)
    .join("\n");
}
