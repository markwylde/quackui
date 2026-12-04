import {
  type ExportFact,
  type Filter,
  type FilterOp,
  type PromptAnswer,
  periodLabel,
  type ReportDefinition,
  type RunLabels,
} from "@quackui/shared";
import { valueLabel } from "./chart.ts";
import { activeSelections, type Selections } from "./crossfilter.ts";
import type { DrillState } from "./drill.ts";

const OP_TEXT: Record<FilterOp, string> = {
  eq: "is",
  ne: "is not",
  in: "is one of",
  not_in: "is not one of",
  lt: "<",
  lte: "≤",
  gt: ">",
  gte: "≥",
  between: "between",
  contains: "contains",
  starts_with: "starts with",
  is_null: "is empty",
  not_null: "is not empty",
  in_period: "in",
};

/** Ends the description of a filter that ignores case. */
export const ANY_CASE = " (any case)";

/** "Year is 2024", "Order date in Last 30 days". */
export function filterText(
  f: Pick<Filter, "field" | "op" | "values" | "ignoreCase">,
  label: (id: string) => string,
) {
  const values = (f.values ?? []).map((v) =>
    f.op === "in_period" && typeof v === "string" ? periodLabel(v) : valueLabel(v),
  );
  const text = values.join(f.op === "between" ? " and " : ", ");
  return `${label(f.field)} ${OP_TEXT[f.op]}${text ? ` ${text}` : ""}${f.ignoreCase ? ANY_CASE : ""}`;
}

/**
 * The prompt answers and report filters in effect, each block's drill path and cross-filter
 * selection, as facts for a
 * exported file's information sheet or a printout's header.
 */
export function describeContext(
  def: ReportDefinition,
  answers: Record<string, PromptAnswer | undefined>,
  labels: RunLabels,
  opts: {
    drill?: Record<string, DrillState | null>;
    selections?: Selections;
    blockTitle?: (id: string) => string;
  } = {},
): ExportFact[] {
  const label = (id: string) => labels.fields[id] ?? id;
  const facts: ExportFact[] = [];
  for (const f of def.filters) {
    if (!f.prompt) {
      facts.push({ label: "Filter", value: filterText(f, label) });
      continue;
    }
    const name = labels.prompts[f.id] ?? f.prompt.label ?? label(f.field);
    const answer = answers[f.id];
    const values =
      answer === null ? null : answer?.length ? answer : f.values?.length ? f.values : null;
    facts.push({
      label: `Prompt: ${name}`,
      value: values
        ? filterText({ field: f.field, op: f.op, values, ignoreCase: f.ignoreCase }, label)
        : answer === null
          ? "Cleared"
          : "No answer",
    });
  }
  for (const [blockId, state] of Object.entries(opts.drill ?? {})) {
    if (!state?.steps.length) continue;
    facts.push({
      label: `Drill: ${opts.blockTitle?.(blockId) ?? blockId}`,
      value: `${label(state.field)}: ${state.steps.map((s) => valueLabel(s.value)).join(" > ")}`,
    });
  }
  for (const { block, terms } of activeSelections(def, opts.selections ?? {})) {
    facts.push({
      label: `Selection: ${opts.blockTitle?.(block.id) ?? block.id}`,
      value: terms
        .map((t) => filterText({ field: t.field, op: "eq", values: [t.value] }, label))
        .join(", "),
    });
  }
  return facts;
}
