import { identityProblems, referencedIds } from "@quackui/formula";
import {
  CASE_OPS,
  type DataBlock,
  type Filter,
  type FilterValue,
  isDataBlock,
  isLegacyChartType,
  isNumberFilterValue,
  type KpiBlock,
  MAX_BLOCK_FIELDS,
  type ModelDefinition,
  OP_ARITY,
  PROMPT_OPS,
  parsePeriod,
  type ReportDefinition,
  type ReportFilter,
  type ReportProblem,
} from "@quackui/shared";
import { chartRoleProblems } from "./chart-roles.ts";
import { conditionalProblems } from "./conditional.ts";
import {
  blockFields,
  blockZones,
  type FieldIndex,
  type FieldInfo,
  type MeasureKinds,
  reportFieldIndex,
  ZONE_LABEL,
  ZONE_ROLE,
} from "./fields.ts";
import { layoutProblems } from "./layout.ts";

/**
 * Report filters (≤ 20) plus block filters (≤ 20) stay at most 40 by schema, leaving room for drill
 * filters under the query engine's 50.
 */
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TEXT_OPS = new Set(["contains", "starts_with"]);
const ORDER_OPS = new Set(["lt", "lte", "gt", "gte", "between"]);

type Kind = FieldInfo["kind"];

function valueFits(kind: Kind, v: FilterValue): boolean {
  switch (kind) {
    case "number":
      return isNumberFilterValue(v);
    case "date":
      return typeof v === "string" && DATE.test(v) && !Number.isNaN(Date.parse(v));
    case "boolean":
      return typeof v === "boolean";
    case "text":
      return typeof v === "string";
  }
}

/**
 * Checks an operator and its values against a field's kind. Returns a problem code and message,
 * or null when the filter fits. `allowEmpty` accepts no values (a prompt with no default).
 */
export function checkFilter(
  f: Pick<Filter, "op" | "values" | "ignoreCase">,
  field: FieldInfo,
  allowEmpty = false,
): { code: string; message: string } | null {
  if (f.ignoreCase && !CASE_OPS.includes(f.op))
    return {
      code: "filter_op",
      message: `${field.label}: ignoring case only works with "contains" and "starts_with", not "${f.op}"`,
    };
  // A Min or Max of a column whose kind isn't known here: only the value count is checked.
  const kindKnown = field.role !== "measure" || field.kindKnown;
  if (f.op === "in_period") {
    if (field.role !== "dimension" || field.kind !== "date")
      return {
        code: "filter_op",
        message: `"In period" only works on date dimensions; ${field.label} isn't one`,
      };
    const values = f.values ?? [];
    if (allowEmpty && values.length === 0) return null;
    if (values.length !== 1 || !parsePeriod(values[0]))
      return {
        code: "filter_values",
        message: `${field.label}: ${JSON.stringify(values[0] ?? null)} isn't a valid period`,
      };
    return null;
  }
  if (kindKnown && TEXT_OPS.has(f.op) && field.kind !== "text")
    return {
      code: "filter_op",
      message: `"${f.op}" only works on text; ${field.label} isn't text`,
    };
  if (kindKnown && ORDER_OPS.has(f.op) && field.kind === "boolean")
    return {
      code: "filter_op",
      message: `${field.label} is yes/no and can't be compared by order`,
    };
  const values = f.values ?? [];
  if (allowEmpty && values.length === 0) return null;
  const [min, max] = OP_ARITY[f.op];
  if (values.length < min || values.length > max)
    return {
      code: "filter_values",
      message:
        min === max
          ? `${field.label}: "${f.op}" needs ${min} value${min === 1 ? "" : "s"}`
          : `${field.label}: "${f.op}" needs ${min} to ${max} values`,
    };
  const bad = kindKnown ? values.find((v) => !valueFits(field.kind, v)) : undefined;
  if (bad !== undefined)
    return {
      code: "filter_values",
      message: `${field.label}: ${JSON.stringify(bad)} isn't a valid ${field.kind === "date" ? "date (YYYY-MM-DD)" : field.kind}`,
    };
  return null;
}

/** Validates a viewer's answer to a prompt; returns a message when it doesn't fit. */
export function validateAnswer(
  filter: ReportFilter,
  values: FilterValue[],
  model: ModelDefinition,
  report: Pick<ReportDefinition, "calculations"> = {},
): string | null {
  const field = reportFieldIndex(model, report).get(filter.field);
  if (!field || field.role !== "dimension") return "This prompt's field is no longer in the model";
  return checkFilter({ op: filter.op, values }, field)?.message ?? null;
}

/** Problems with a report's own calculations: identity, labels and formulas. */
export function calculationProblems(
  def: Pick<ReportDefinition, "calculations">,
  model: ModelDefinition,
  fields: FieldIndex = reportFieldIndex(model, def),
): ReportProblem[] {
  const calcs = def.calculations ?? [];
  const problems: ReportProblem[] = identityProblems(calcs, model, "report").map((p) => ({
    code: p.code,
    message: p.message,
    itemId: p.id,
  }));
  const fold = (s: string) => s.trim().toLowerCase();
  const modelLabels = new Set(
    [...model.dimensions, ...model.measures, ...(model.calculations ?? [])].map((f) =>
      fold(f.label),
    ),
  );
  const labels = new Set<string>();
  for (const c of calcs) {
    if (labels.has(fold(c.label)))
      problems.push({
        code: "duplicate_label",
        message: `Two calculations are called "${c.label}"`,
        itemId: c.id,
      });
    else if (modelLabels.has(fold(c.label)))
      problems.push({
        code: "duplicate_label",
        message: `"${c.label}" is already a model field; give the calculation another name`,
        itemId: c.id,
      });
    labels.add(fold(c.label));
    if (problems.some((p) => p.itemId === c.id && p.code === "calculation_id")) continue;
    const checked = fields.check(c.id);
    if (checked && !checked.ok)
      problems.push({
        code: "invalid_calculation",
        message: `Calculation "${c.label}": ${checked.error.message}`,
        itemId: c.id,
      });
  }
  return problems;
}

/** Where a field is used in a report: blocks, filters and other calculations. */
export function fieldUses(def: ReportDefinition, id: string, label: (id: string) => string) {
  const uses: string[] = [];
  const base = (ref: string) =>
    ref.lastIndexOf("~") > 0 ? ref.slice(0, ref.lastIndexOf("~")) : ref;
  for (const block of def.blocks) {
    if (!isDataBlock(block)) continue;
    const ids = [
      ...blockFields(block),
      ...block.filters.map((f) => f.field),
      ...block.sort.map((s) => s.field),
    ];
    if (ids.some((x) => base(x) === id))
      uses.push(block.title?.trim() || `${block.type} ${block.id}`);
  }
  for (const t of def.tabs) if (t.section?.field === id) uses.push(`the sections of "${t.name}"`);
  for (const f of def.filters)
    if (f.field === id) uses.push(f.prompt ? `prompt "${f.prompt.label}"` : "a report filter");
  for (const c of def.calculations ?? [])
    if (c.id !== id && referencedIds(c.formula).some((r) => base(r) === id))
      uses.push(`calculation "${label(c.id)}"`);
  return uses;
}

export function validateReport(
  def: ReportDefinition,
  model: ModelDefinition,
  /** Measure column kinds from the source catalogs, when known (formulas type-check by them). */
  kinds?: MeasureKinds,
): ReportProblem[] {
  const fields = reportFieldIndex(model, def, kinds);
  const problems: ReportProblem[] = calculationProblems(def, model, fields);
  const add = (p: ReportProblem) => problems.push(p);

  const filterIds = new Set<string>();
  for (const f of def.filters) {
    if (filterIds.has(f.id))
      add({
        code: "duplicate_id",
        message: `Two report filters share the id "${f.id}"`,
        filterId: f.id,
      });
    filterIds.add(f.id);
    const field = fields.get(f.field);
    if (!field) {
      add({
        code: "unknown_field",
        message: `Report filter field "${f.field}" isn't in the model`,
        itemId: f.field,
        filterId: f.id,
      });
      continue;
    }
    if (field.role !== "dimension") {
      add({
        code: "filter_field",
        message: `Report filters take dimensions; ${field.label} is a measure`,
        itemId: f.field,
        filterId: f.id,
      });
      continue;
    }
    if (f.prompt && !(PROMPT_OPS as readonly string[]).includes(f.op))
      add({
        code: "prompt_op",
        message: `A prompt needs an operator that takes values, not "${f.op}"`,
        itemId: f.field,
        filterId: f.id,
      });
    const bad = checkFilter(f, field, !!f.prompt);
    if (bad) add({ ...bad, itemId: f.field, filterId: f.id });
  }

  const tabIds = new Set<string>();
  const tabNames = new Set<string>();
  for (const tab of def.tabs) {
    if (tabIds.has(tab.id))
      add({ code: "duplicate_id", message: `Two tabs share the id "${tab.id}"`, tabId: tab.id });
    tabIds.add(tab.id);
    const name = tab.name.trim().toLowerCase();
    if (tabNames.has(name))
      add({
        code: "duplicate_tab_name",
        message: `Two tabs are called "${tab.name}"`,
        tabId: tab.id,
      });
    tabNames.add(name);
    if (!tab.section) continue;
    const field = fields.get(tab.section.field);
    if (!field)
      add({
        code: "unknown_field",
        message: `"${tab.name}" is sectioned by "${tab.section.field}", which isn't in the model`,
        itemId: tab.section.field,
        tabId: tab.id,
      });
    else if (field.role !== "dimension")
      add({
        code: "section_field",
        message: `Sections take a dimension; ${field.label} is a measure`,
        itemId: tab.section.field,
        tabId: tab.id,
      });
  }

  const blockIds = new Set<string>();
  for (const block of def.blocks) {
    if (blockIds.has(block.id))
      add({
        code: "duplicate_id",
        message: `Two blocks share the id "${block.id}"`,
        blockId: block.id,
      });
    blockIds.add(block.id);
    if (!tabIds.has(block.tabId))
      add({
        code: "unknown_tab",
        message: `This block is on a tab the report doesn't have`,
        blockId: block.id,
      });
    if (isDataBlock(block)) problems.push(...validateBlock(block, fields));
    else if (block.type === "image" && block.imageId && !block.alt && !block.decorative)
      add({
        code: "image_alt",
        message: `"${block.title || block.id}" needs alternative text, or to be marked decorative`,
        blockId: block.id,
      });
  }
  problems.push(...layoutProblems(def));
  return problems;
}

export function validateBlock(block: DataBlock, fields: Map<string, FieldInfo>): ReportProblem[] {
  const problems: ReportProblem[] = [];
  const add = (p: Omit<ReportProblem, "blockId">) => problems.push({ ...p, blockId: block.id });
  const seen = new Set<string>();
  const specialised = block.type === "chart" && !isLegacyChartType(block.chart);
  for (const { zone, ids } of specialised ? [] : blockZones(block)) {
    for (const id of ids) {
      const field = fields.get(id);
      if (seen.has(id))
        add({
          code: "duplicate_field",
          message: `${field?.label ?? id} is used twice`,
          itemId: id,
        });
      seen.add(id);
      if (!field) {
        add({ code: "unknown_field", message: `"${id}" isn't in the model`, itemId: id });
        continue;
      }
      const role = ZONE_ROLE[zone];
      if (role !== "any" && field.role !== role)
        add({
          code: "wrong_role",
          message: `${ZONE_LABEL[zone]} ${zone === "value" ? "takes" : "take"} ${role === "dimension" ? "dimensions" : "measures"}; ${field.label} is a ${field.role}`,
          itemId: id,
        });
    }
  }

  // Each zone is capped by schema; together they must still fit one query.
  const count = new Set(blockFields(block)).size;
  if (count > MAX_BLOCK_FIELDS)
    add({
      code: "too_many_fields",
      message: `A block shows at most ${MAX_BLOCK_FIELDS} fields; this one has ${count}`,
    });

  const shown = new Set(blockFields(block));
  const sorted = new Set<string>();
  for (const s of block.sort) {
    if (!shown.has(s.field))
      add({
        code: "sort_field",
        message: `Sorting by ${fields.get(s.field)?.label ?? s.field}, which the block doesn't show`,
        itemId: s.field,
      });
    if (sorted.has(s.field))
      add({
        code: "duplicate_sort",
        message: `${fields.get(s.field)?.label ?? s.field} is sorted twice`,
        itemId: s.field,
      });
    sorted.add(s.field);
  }

  if (block.type === "chart") {
    for (const problem of chartRoleProblems(block, fields)) add(problem);
  }

  if (block.type === "chart" && !specialised) {
    if (block.chart === "pie" && block.measures.length > 1)
      add({ code: "pie_measures", message: "A pie shows one measure" });
    if (block.chart === "pie" && block.series)
      add({ code: "pie_series", message: "A pie can't have a series", itemId: block.series });
    if (block.series && block.measures.length > 1)
      add({
        code: "series_measures",
        message: "A chart with a series shows one measure",
        itemId: block.series,
      });
    if (block.series && block.limit !== undefined)
      add({
        code: "series_limit",
        message: "Top N can't be combined with a series",
        itemId: block.series,
      });
  }

  if (block.type === "kpi") for (const problem of kpiProblems(block, fields)) add(problem);

  for (const problem of drillThroughProblems(block, fields)) add(problem);

  for (const problem of conditionalProblems(block, fields)) add(problem);

  for (const f of block.filters) {
    const field = fields.get(f.field);
    if (!field) {
      add({
        code: "unknown_field",
        message: `Filter field "${f.field}" isn't in the model`,
        itemId: f.field,
      });
      continue;
    }
    if (field.role === "measure") {
      if (field.analytic) {
        add({
          code: "filter_field",
          message: `${field.label} compares rows of the result, so it can't be filtered on`,
          itemId: f.field,
        });
        continue;
      }
      if (block.type === "crosstab") {
        add({
          code: "filter_field",
          message: "Crosstabs can't filter on measures: totals would disagree with the cells",
          itemId: f.field,
        });
        continue;
      }
      if (!shown.has(f.field)) {
        add({
          code: "filter_field",
          message: `Filtering on ${field.label} needs it in the block`,
          itemId: f.field,
        });
        continue;
      }
    }
    const bad = checkFilter(f, field);
    if (bad) add({ ...bad, itemId: f.field });
  }
  return problems;
}

/**
 * A block's drill-through: it needs a measure to list rows of, and Show rows columns must each
 * have a value per row (drill-through).
 */
export function drillThroughProblems(
  block: DataBlock,
  fields: Map<string, FieldInfo>,
): Omit<ReportProblem, "blockId">[] {
  const dt = block.drillThrough;
  if (!dt) return [];
  const out: Omit<ReportProblem, "blockId">[] = [];
  if (!blockFields(block).some((id) => fields.get(id)?.role === "measure"))
    out.push({
      code: "drill_through",
      message: "Drill-through needs a measure in the block to list the rows of",
    });
  if (!("columns" in dt)) return out;
  const seen = new Set<string>();
  for (const id of dt.columns) {
    const field = fields.get(id);
    if (seen.has(id)) {
      out.push({
        code: "duplicate_field",
        message: `${field?.label ?? id} is listed twice in drill-through`,
        itemId: id,
      });
      continue;
    }
    seen.add(id);
    if (!field) {
      out.push({
        code: "unknown_field",
        message: `Drill-through column "${id}" isn't in the model`,
        itemId: id,
      });
      continue;
    }
    if (field.role !== "measure") continue;
    const why = field.calculation
      ? "is calculated from totals"
      : id.includes("~")
        ? "is an aggregation"
        : field.base.column === null
          ? "counts rows"
          : null;
    if (why)
      out.push({
        code: "drill_through",
        message: `${field.label} ${why}, so it has no value per row to list`,
        itemId: id,
      });
  }
  return out;
}

/** A KPI's target and comparison fields: known, and of the right role and kind (kpi-tiles). */
function kpiProblems(
  block: KpiBlock,
  fields: Map<string, FieldInfo>,
): Omit<ReportProblem, "blockId">[] {
  const out: Omit<ReportProblem, "blockId">[] = [];
  if (block.target?.kind === "measure") {
    const id = block.target.field;
    const field = fields.get(id);
    if (!field)
      out.push({ code: "unknown_field", message: `Target "${id}" isn't in the model`, itemId: id });
    else if (field.role !== "measure")
      out.push({
        code: "wrong_role",
        message: `A target is a number or a measure; ${field.label} is a dimension`,
        itemId: id,
      });
    else if (id === block.measure)
      out.push({
        code: "kpi_target",
        message: `${field.label} can't be its own target`,
        itemId: id,
      });
  }
  const cmp = block.comparison;
  if (cmp) {
    const field = fields.get(cmp.field);
    if (!field)
      out.push({
        code: "unknown_field",
        message: `Comparison field "${cmp.field}" isn't in the model`,
        itemId: cmp.field,
      });
    else if (field.role !== "dimension" || field.kind !== "date")
      out.push({
        code: "kpi_comparison",
        message: `Comparisons need a date dimension; ${field.label} isn't one`,
        itemId: cmp.field,
      });
    if (cmp.period !== undefined && !parsePeriod(cmp.period))
      out.push({
        code: "kpi_comparison",
        message: `${JSON.stringify(cmp.period)} isn't a valid period`,
        itemId: cmp.field,
      });
  }
  return out;
}

/**
 * Report calculations kept under the same id whose role or result type changed while the new
 * definition still uses them: refused on save, as the editor refuses them (with the uses).
 */
export function calculationChangeProblems(
  previous: Pick<ReportDefinition, "calculations"> | undefined,
  next: ReportDefinition,
  model: ModelDefinition,
  kinds?: MeasureKinds,
): ReportProblem[] {
  const before = new Map((previous?.calculations ?? []).map((c) => [c.id, c]));
  if (!before.size || !next.calculations?.length) return [];
  const old = reportFieldIndex(model, previous ?? {}, kinds);
  const now = reportFieldIndex(model, next, kinds);
  const out: ReportProblem[] = [];
  for (const c of next.calculations) {
    const was = before.get(c.id) && old.get(c.id);
    const is = now.get(c.id);
    if (!was || !is || (was.role === is.role && was.kind === is.kind)) continue;
    const uses = fieldUses(next, c.id, (id) => now.get(id)?.label ?? id);
    if (!uses.length) continue;
    out.push({
      code: "calculation_in_use",
      itemId: c.id,
      message: `"${c.label}" is used by ${uses.join(", ")}, so its role and result type can't change`,
    });
  }
  return out;
}
