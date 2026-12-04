/** A KPI tile (kpi-tiles): one measure, its target and its change against an earlier period. */
import {
  cellFormatter,
  formatValue,
  type KpiTone,
  type KpiValues,
  kpiValues,
  signed,
} from "@quackui/report";
import {
  type ColumnFormat,
  type KpiBlock,
  MASK,
  periodLabel,
  type QueryResult,
  type ResultValue,
} from "@quackui/shared";
import { ArrowDown, ArrowUp, Minus } from "lucide-react";
import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { CellContent, cellColors, cellProps } from "./ConditionalCell";
import { type ThroughHandler, ThroughValue } from "./through";

const PERCENT: ColumnFormat = { kind: "percent", decimals: 1 };
const DASH = "—";

const TONE_CLASS: Record<KpiTone, string> = {
  positive: "text-[var(--cf-positive-text)]",
  negative: "text-[var(--cf-negative-text)]",
  neutral: "text-stone-500",
};

const text = (v: ResultValue | undefined, format?: ColumnFormat): string => {
  if (v === MASK) return MASK;
  const t = formatValue(v, "number", "measure", format);
  return t === "" ? DASH : t;
};
const ratio = (n: number | null | undefined) =>
  n === null || n === undefined ? DASH : signed(0, formatValue(n, "number", "measure", PERCENT));

/** What the comparison is against, for its caption. */
function against(block: KpiBlock): string {
  const cmp = block.comparison;
  if (!cmp) return "";
  const what = cmp.against === "year" ? "same period last year" : "previous period";
  return cmp.period ? `vs ${what} (${periodLabel(cmp.period)})` : `vs ${what}`;
}

export function KpiView({
  block,
  results,
  label,
  note: given,
  through,
}: {
  block: KpiBlock;
  /** The value opens the rows behind it, or another report. */
  through?: ThroughHandler;
  results: { main: QueryResult; comparison?: QueryResult };
  label: (id: string) => string;
  /** Why there is no comparison although the KPI asks for one. */
  note?: string;
}) {
  // A stored run or a print has no query to ask: no comparison part means it couldn't run.
  const note =
    given ??
    (block.comparison && !results.comparison
      ? `No comparison: it needs a period on ${label(block.comparison.field)}.`
      : undefined);
  const k: KpiValues = useMemo(() => kpiValues(block, results), [block, results]);
  const format = block.format ?? k.valueColumn?.format;
  const style = useMemo(() => {
    if (!block.conditional || !k.valueColumn || k.valueColumn.masked) return null;
    const f = cellFormatter(block.conditional, k.valueColumn.kind, () => [k.value], format);
    return f?.(k.value) ?? null;
  }, [block.conditional, k.value, k.valueColumn, format]);
  const value = text(k.value, format);
  const name = block.measure ? label(block.measure) : "";
  const targetFormat = block.target?.kind === "measure" ? k.targetColumn?.format : format;
  const Arrow =
    k.direction === "up"
      ? ArrowUp
      : k.direction === "down"
        ? ArrowDown
        : k.direction === "flat"
          ? Minus
          : null;
  return (
    <div
      data-kpi={block.id}
      className="flex h-full min-h-0 flex-col justify-center gap-1 overflow-hidden px-4 py-2"
    >
      <p className="truncate text-xs font-medium tracking-wide text-stone-500 uppercase">{name}</p>
      <p
        data-kpi-value=""
        data-part="kpiValue"
        {...cellProps(style)}
        style={cellColors(style)}
        className={cn(
          "w-fit max-w-full truncate rounded-md text-3xl font-semibold tabular-nums text-stone-900",
          style?.kind === "rule" && style.apply === "fill" && "px-2",
          style?.kind === "rule" && style.bold && "font-black",
        )}
      >
        <CellContent style={style} text={value}>
          {through && block.measure && value !== MASK && value !== DASH ? (
            <ThroughValue
              through={through}
              point={{ measure: block.measure, values: {} }}
              text={value}
              styled
            />
          ) : undefined}
        </CellContent>
      </p>
      {block.target && (
        <p data-kpi-target="" className="truncate text-sm text-stone-600 tabular-nums">
          Target {text(k.target, targetFormat)} ·{" "}
          <span className="font-medium">{ratio(k.ofTarget)}</span> of target
        </p>
      )}
      {block.comparison && !note && (
        <p
          data-kpi-change={k.tone ?? "unknown"}
          className="flex min-w-0 items-center gap-1 text-sm tabular-nums"
        >
          <span
            className={cn(
              "flex shrink-0 items-center gap-0.5 font-medium whitespace-nowrap",
              TONE_CLASS[k.tone ?? "neutral"],
            )}
          >
            {Arrow && <Arrow aria-hidden className="size-3.5" />}
            <span className="sr-only">
              {k.direction === "up"
                ? "Up"
                : k.direction === "down"
                  ? "Down"
                  : k.direction === "flat"
                    ? "No change"
                    : "Change unknown"}
              {k.tone === "positive" ? ", good" : k.tone === "negative" ? ", bad" : ""}:{" "}
            </span>
            {k.change === null || k.change === undefined
              ? DASH
              : signed(k.change, formatValue(Math.abs(k.change), "number", "measure", format))}{" "}
            (
            {k.changePct === null || k.changePct === undefined
              ? DASH
              : signed(
                  k.changePct,
                  formatValue(Math.abs(k.changePct), "number", "measure", PERCENT),
                )}
            )
          </span>
          <span className="truncate text-stone-500">
            {against(block)}: {text(k.previous, format)}
          </span>
        </p>
      )}
      {note && <p className="text-xs text-stone-500">{note}</p>}
    </div>
  );
}
