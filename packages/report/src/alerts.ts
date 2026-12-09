/**
 * Schedule alerts (add-scheduled-delivery-and-alerts D4): whether a block's returned results meet
 * a condition. Pure. Anything doubtful is "not evaluated", never "false".
 */
import {
  type Alert,
  type AlertMatch,
  type AlertOp,
  type AlertReason,
  type AlertResult,
  blockTypeName,
  type DataBlock,
  isDataBlock,
  MASK,
  MAX_ALERT_MATCHES,
  type ModelDefinition,
  type QueryResult,
  type ReportDefinition,
  type ResultValue,
} from "@quackui/shared";
import { valueLabel } from "./chart.ts";
import { compareNumbers } from "./conditional.ts";
import { blockFields, type FieldIndex, type MeasureKinds, reportFieldIndex } from "./fields.ts";
import { foldIndex, labelOther } from "./folds.ts";
import { sectionOf } from "./sections.ts";
import { cutByMaxRows } from "./truncation.ts";

export const ALERT_OP_TEXT: Record<AlertOp, string> = {
  gt: "greater than",
  gte: "at least",
  lt: "less than",
  lte: "at most",
  eq: "equal to",
  ne: "not equal to",
  between: "between",
  not_between: "not between",
};

/** The numeric measures a block shows, in display order: what an alert can watch. */
export function alertMeasures(block: DataBlock, fields: FieldIndex): string[] {
  if (block.type === "chart" && block.unavailableChart) return [];
  return [...new Set(blockFields(block))].filter((id) => {
    const f = fields.get(id);
    return f?.role === "measure" && f.kind === "number";
  });
}

const blockName = (def: Pick<ReportDefinition, "blocks">, blockId: string): string => {
  const i = def.blocks.findIndex((b) => b.id === blockId);
  const b = def.blocks[i];
  if (!b) return blockId;
  const kind = blockTypeName(b.type);
  return b.title?.trim() || `${kind} ${i + 1}`;
};

/** Why an alert doesn't fit a report and model, or null. */
export function alertProblem(
  alert: Alert,
  def: ReportDefinition,
  model: ModelDefinition,
  kinds?: MeasureKinds,
): string | null {
  const block = def.blocks.find((b) => b.id === alert.blockId);
  if (block && !isDataBlock(block)) return "Alerts watch data blocks, not text or images";
  if (!block) return "The alert's block is no longer in the report";
  const fields = reportFieldIndex(model, def, kinds);
  if (!alertMeasures(block, fields).includes(alert.measure))
    return `The alert needs a numeric measure that "${blockName(def, alert.blockId)}" shows`;
  const [a, b] = alert.values;
  if (a !== undefined && b !== undefined && (compareNumbers(a, b) ?? 0) > 0)
    return "The alert's first number must not be greater than its second";
  return null;
}

/** "Returns table: Return rate greater than 0.05". */
export function alertText(
  alert: Alert,
  def: ReportDefinition,
  label: (fieldId: string) => string,
): string {
  return `${blockName(def, alert.blockId)}: ${label(alert.measure)} ${ALERT_OP_TEXT[alert.op]} ${alert.values.join(" and ")}`;
}

/** Whether a value meets the condition. Empty and non-numeric values never do. */
export function alertMatches(alert: Pick<Alert, "op" | "values">, value: ResultValue): boolean {
  if (value === null || typeof value === "boolean") return false;
  const [a, b] = alert.values;
  if (a === undefined) return false;
  const low = compareNumbers(value, a);
  if (low === null) return false;
  switch (alert.op) {
    case "gt":
      return low > 0;
    case "gte":
      return low >= 0;
    case "lt":
      return low < 0;
    case "lte":
      return low <= 0;
    case "eq":
      return low === 0;
    case "ne":
      return low !== 0;
    case "between":
    case "not_between": {
      const high = b === undefined ? null : compareNumbers(value, b);
      if (high === null) return false;
      const inside = low >= 0 && high <= 0;
      return alert.op === "between" ? inside : !inside;
    }
  }
}

/**
 * The rows of a block's main result within its Max rows, and whether any may be missing. A table's
 * or chart's Max rows is its query's limit, so a cut there sets `truncated`; a crosstab's Max rows
 * keeps its first row combinations, as `pivot` does.
 */
export function returnedRows(
  block: DataBlock,
  main: QueryResult,
  /** The dimension of the block's section: Max rows then applies within each of its values. */
  sectionField?: string,
): { rows: ResultValue[][]; incomplete: boolean } {
  if (block.type !== "crosstab" || block.limit === undefined)
    return { rows: main.rows, incomplete: main.truncated || cutByMaxRows(block, main) };
  const si = sectionField ? main.columns.findIndex((c) => c.id === sectionField) : -1;
  const at = block.rows.map((id) => main.columns.findIndex((c) => c.id === id));
  const sections = new Map<string, Set<string>>();
  let cut = false;
  const rows = main.rows.filter((row) => {
    const section = si < 0 ? "" : JSON.stringify(row[si] ?? null);
    const kept = sections.get(section) ?? new Set<string>();
    sections.set(section, kept);
    const key = JSON.stringify(at.map((i) => row[i] ?? null));
    if (kept.has(key)) return true;
    if (kept.size >= (block.limit as number)) {
      cut = true;
      return false;
    }
    kept.add(key);
    return true;
  });
  return { rows, incomplete: main.truncated || cut };
}

/**
 * The rows an alert checks: `returnedRows` without a chart's "Other" rows. They aren't categories,
 * and the values they combine weren't checked one by one, so the result is incomplete
 * (charts-cut-off-data). Deliveries keep "Other" rows: they use `returnedRows`.
 */
export function alertRows(
  block: DataBlock,
  main: QueryResult,
  sectionField?: string,
): { rows: ResultValue[][]; incomplete: boolean } {
  const returned = returnedRows(block, main, sectionField);
  const other = foldIndex(main);
  // Folded results are charts', whose returned rows are the result's own, in its order.
  if (!other.any || returned.rows !== main.rows) return returned;
  return { rows: main.rows.filter((_, i) => !other.row(i)), incomplete: true };
}

/**
 * The rows a delivery sends: `returnedRows` with a chart's "Other" rows kept and written "Other".
 * Combining values into "Other" isn't missing data, so it never makes the result incomplete.
 */
export function deliveryRows(
  block: DataBlock,
  main: QueryResult,
  sectionField?: string,
): { rows: ResultValue[][]; incomplete: boolean } {
  const returned = returnedRows(block, main, sectionField);
  return returned.rows === main.rows ? { ...returned, rows: labelOther(main) } : returned;
}

/** What happened to the alert's block in a run. */
export type AlertInput =
  | { status: "ok"; main: QueryResult }
  | { status: "failed" | "not_run" }
  | { status: "run"; reason: "run_failed" | "run_cancelled" | "run_skipped" };

export function evaluateAlert(
  alert: Alert,
  def: ReportDefinition,
  label: (fieldId: string) => string,
  /** From `alertProblem`, against the model version the run used. */
  problem: string | null,
  input: AlertInput,
): AlertResult {
  const unknown = (reason: AlertReason): AlertResult => ({
    alert,
    condition: alertText(alert, def, label),
    outcome: "not_evaluated",
    reason,
    matchCount: 0,
    matches: [],
  });
  if (input.status === "run") return unknown(input.reason);
  if (problem) return unknown("invalid");
  if (input.status === "failed") return unknown("block_failed");
  if (input.status !== "ok") return unknown("block_not_run");
  const block = def.blocks.find((b) => b.id === alert.blockId) as DataBlock;
  const { main } = input;
  const mi = main.columns.findIndex((c) => c.id === alert.measure);
  if (mi < 0 || main.columns[mi]?.kind !== "number") return unknown("invalid");
  if (main.columns[mi]?.masked) return unknown("masked");
  const { rows, incomplete } = alertRows(block, main, sectionOf(def, block)?.field);
  const dims = main.columns.flatMap((c, i) => (c.role === "dimension" ? [i] : []));
  const matches: AlertMatch[] = [];
  let matchCount = 0;
  for (const row of rows) {
    const value = row[mi] ?? null;
    if (!alertMatches(alert, value)) continue;
    matchCount++;
    if (matches.length < MAX_ALERT_MATCHES)
      matches.push({
        labels: dims.map((i) => ({
          label: main.columns[i]?.label ?? "",
          value: main.columns[i]?.masked ? MASK : valueLabel(row[i] ?? null),
        })),
        value: String(value),
      });
  }
  if (!matchCount && incomplete) return unknown("incomplete");
  return {
    alert,
    condition: alertText(alert, def, label),
    outcome: matchCount ? "true" : "false",
    reason: null,
    matchCount,
    matches,
  };
}
