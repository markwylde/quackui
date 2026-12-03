import { formatValue } from "@quackui/report";
import {
  MAX_COLUMN_DECIMALS,
  parsePattern,
  type ValueFormat,
  type ValueFormatKind,
  type ValueKind,
} from "@quackui/shared";
import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

const KIND_NAME: Record<ValueFormatKind, string> = {
  number: "Number",
  percent: "Percent",
  currency: "Currency",
  compact: "Compact",
  custom: "Custom",
  date: "Date",
};
const UNIT_NAME = { day: "Date", month: "Month", year: "Year" } as const;
const NUMBER_KINDS: ValueFormatKind[] = ["number", "percent", "currency", "compact", "custom"];
const COMMON_CURRENCIES = ["GBP", "USD", "EUR", "JPY", "CHF", "CAD", "AUD", "INR", "CNY"];

/** Currency codes to offer: the runtime's list when it has one, common ones first. */
function currencies(current?: string): string[] {
  let all: string[] = [];
  try {
    all = (Intl as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.(
      "currency",
    ) as string[];
  } catch {
    // Older runtimes: the common codes only.
  }
  return [...new Set([...COMMON_CURRENCIES, ...(all ?? []), ...(current ? [current] : [])])];
}

/** A format in a few words, e.g. "Currency, GBP" or "Number, 2 decimals". */
export function describeFormat(format: ValueFormat): string {
  switch (format.kind) {
    case "date":
      return UNIT_NAME[format.unit];
    case "currency":
      return `Currency, ${format.currency}`;
    case "custom":
      return `Custom, ${format.pattern}`;
    default:
      return `${KIND_NAME[format.kind]}, ${format.decimals} decimal${format.decimals === 1 ? "" : "s"}`;
  }
}

/** The kinds a value of this kind can be shown as; none for text and booleans. */
export function formatKindsFor(kind: ValueKind | undefined): ValueFormatKind[] {
  if (kind === "date") return ["date"];
  if (kind === "number") return NUMBER_KINDS;
  return [];
}

function startFormat(kind: ValueFormatKind): ValueFormat {
  switch (kind) {
    case "number":
      return { kind, decimals: 2, thousands: true };
    case "percent":
      return { kind, decimals: 1 };
    case "currency":
      return { kind, currency: "GBP", decimals: 2 };
    case "compact":
      return { kind, decimals: 1 };
    case "custom":
      return { kind, pattern: "#,##0.00" };
    case "date":
      return { kind, unit: "day" };
  }
}

const clampDecimals = (n: string) =>
  Math.max(0, Math.min(MAX_COLUMN_DECIMALS, Number.parseInt(n, 10) || 0));

/** An input that commits on Enter or blur, and drops its draft on Escape. */
function Draft({
  id,
  label,
  value,
  type = "text",
  onCommit,
  problem,
  describedBy,
}: {
  id: string;
  label: string;
  value: string;
  type?: "text" | "number";
  onCommit: (v: string) => void;
  problem?: (draft: string) => string | null;
  describedBy?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const why = draft !== null && problem ? problem(draft) : null;
  const commit = () => {
    if (draft === null || why) return;
    onCommit(draft);
    setDraft(null);
  };
  return (
    <label htmlFor={id} className="block">
      <span className="mb-1 block text-xs text-stone-500">{label}</span>
      <Input
        id={id}
        type={type}
        {...(type === "number" ? { min: 0, max: MAX_COLUMN_DECIMALS } : {})}
        value={draft ?? value}
        aria-invalid={!!why}
        aria-describedby={describedBy}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") setDraft(null);
        }}
        className="h-7 text-xs"
      />
      {why && (
        <span role="alert" className="mt-1 block text-xs text-bad">
          {why}
        </span>
      )}
    </label>
  );
}

const SAMPLES = [1234.5, -1234.5];

/**
 * Chooses how a field's values are shown. Automatic means the model default when `inherited` is
 * given, which the choice names.
 */
export function FormatControl({
  id,
  value,
  onChange,
  valueKind,
  inherited,
  label = "Format",
}: {
  id: string;
  value: ValueFormat | undefined;
  onChange: (format: ValueFormat | undefined) => void;
  valueKind: ValueKind | undefined;
  inherited?: ValueFormat;
  label?: string;
}) {
  const kinds = formatKindsFor(valueKind);
  // A saved format the kind no longer offers still shows, so it can be cleared.
  const offered = value && !kinds.includes(value.kind) ? [...kinds, value.kind] : kinds;
  const fmt = value;
  const auto = inherited ? `Automatic (${describeFormat(inherited)})` : "Automatic";
  const previewId = `${id}-preview`;
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="block">
        <span className="mb-1 block text-xs text-stone-500">{label}</span>
        <Select
          id={id}
          value={fmt?.kind ?? "auto"}
          onChange={(e) => {
            const k = e.target.value;
            onChange(k === "auto" ? undefined : startFormat(k as ValueFormatKind));
          }}
          className="h-7 text-xs"
        >
          <option value="auto">{auto}</option>
          {offered.map((k) => (
            <option key={k} value={k}>
              {KIND_NAME[k]}
            </option>
          ))}
        </Select>
      </label>
      {fmt?.kind === "currency" && (
        <label htmlFor={`${id}-currency`} className="block">
          <span className="mb-1 block text-xs text-stone-500">Currency</span>
          <Select
            id={`${id}-currency`}
            value={fmt.currency}
            onChange={(e) => onChange({ ...fmt, currency: e.target.value })}
            className="h-7 text-xs"
          >
            {currencies(fmt.currency).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        </label>
      )}
      {fmt && "decimals" in fmt && (
        <div className="flex items-end gap-2">
          <div className="w-24">
            <Draft
              id={`${id}-decimals`}
              label="Decimals"
              type="number"
              value={String(fmt.decimals)}
              onCommit={(v) => onChange({ ...fmt, decimals: clampDecimals(v) })}
            />
          </div>
          {fmt.kind === "number" && (
            <label className="flex h-7 items-center gap-1.5 text-[13px]">
              <input
                type="checkbox"
                checked={fmt.thousands}
                onChange={(e) => onChange({ ...fmt, thousands: e.target.checked })}
              />
              Thousands separator
            </label>
          )}
        </div>
      )}
      {fmt?.kind === "custom" && (
        <>
          <Draft
            id={`${id}-pattern`}
            label="Pattern"
            value={fmt.pattern}
            describedBy={previewId}
            problem={(p) => {
              const parsed = parsePattern(p);
              return parsed.ok ? null : parsed.problem;
            }}
            onCommit={(pattern) => onChange({ kind: "custom", pattern })}
          />
          <p id={previewId} className="text-xs text-fg-3">
            Preview: {SAMPLES.map((n) => formatValue(n, "number", "measure", fmt)).join(" · ")}
          </p>
        </>
      )}
      {fmt?.kind === "date" && (
        <label htmlFor={`${id}-unit`} className="block">
          <span className="mb-1 block text-xs text-stone-500">Show as</span>
          <Select
            id={`${id}-unit`}
            value={fmt.unit}
            onChange={(e) =>
              onChange({ kind: "date", unit: e.target.value as "day" | "month" | "year" })
            }
            className="h-7 text-xs"
          >
            <option value="day">Date</option>
            <option value="month">Month</option>
            <option value="year">Year</option>
          </Select>
        </label>
      )}
    </div>
  );
}
