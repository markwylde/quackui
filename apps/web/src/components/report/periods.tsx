import {
  datesLabel,
  formatPeriod,
  LAST_UNITS,
  type LastUnit,
  PERIOD_UNITS,
  type Period,
  type PeriodUnit,
  parsePeriod,
  periodLabel,
  type QueryResult,
  type ResolvedPeriod,
  resolvePeriod,
} from "@quackui/shared";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

/** The browser's IANA zone: the default for new reports. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Every zone the browser knows, for the report time zone picker. */
export function timeZones(current?: string): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  const all = intl.supportedValuesOf?.("timeZone") ?? [];
  return [...new Set(["UTC", ...(current ? [current] : []), ...all])];
}

type Kind = Period["kind"];
const KINDS: [Kind, string][] = [
  ["today", "Today"],
  ["yesterday", "Yesterday"],
  ["last", "Last N"],
  ["this", "This"],
  ["previous", "Previous"],
  ["todate", "To date"],
  ["range", "Fixed range"],
];
const UNIT_NAMES: Record<LastUnit, string> = {
  day: "days",
  week: "weeks",
  month: "months",
  quarter: "quarters",
  year: "years",
};

/** A draft of the picker, which may not be a complete period yet (an empty N or date). */
type Draft = { kind: Kind; n: string; unit: LastUnit; start: string; end: string };

function draftOf(token: string | undefined): Draft {
  const p = parsePeriod(token);
  const base: Draft = { kind: "last", n: "30", unit: "day", start: "", end: "" };
  if (!p) return base;
  switch (p.kind) {
    case "last":
      return { ...base, kind: "last", n: String(p.n), unit: p.unit };
    case "range":
      return { ...base, kind: "range", start: p.start, end: p.end };
    case "this":
    case "previous":
    case "todate":
      return { ...base, kind: p.kind, unit: p.unit };
    default:
      return { ...base, kind: p.kind };
  }
}

/**
 * The draft as a token. An unfinished draft (no N, a missing date) gives an invalid token rather
 * than none, so forms flag it instead of silently dropping the answer.
 */
function tokenOf(d: Draft): string {
  switch (d.kind) {
    case "today":
    case "yesterday":
      return d.kind;
    case "last":
      return `last:${/^\d+$/.test(d.n) ? Number(d.n) : d.n}:${d.unit}`;
    case "range":
      return `range:${d.start}:${d.end}`;
    default: {
      const unit: PeriodUnit = d.unit === "day" ? "month" : d.unit;
      return formatPeriod({ kind: d.kind, unit });
    }
  }
}

/**
 * Picks a period: today, yesterday, last N days to years, this or previous week to year, week to
 * year to date, or a fixed range. Shows the dates it means now in `timeZone`.
 */
export function PeriodInput({
  label,
  value,
  onChange,
  timeZone = "UTC",
}: {
  label: string;
  value: string | undefined;
  onChange: (token: string) => void;
  timeZone?: string;
}) {
  const [draft, setDraft] = useState(() => draftOf(value));
  const lastValue = useRef(value);
  if (lastValue.current !== value) {
    lastValue.current = value;
    if (value !== tokenOf(draft)) setDraft(draftOf(value));
  }
  const update = (next: Draft) => {
    setDraft(next);
    const token = tokenOf(next);
    lastValue.current = token;
    onChange(token);
  };
  const dates = resolvePeriod(tokenOf(draft), new Date(), timeZone);
  const units = draft.kind === "last" ? LAST_UNITS : PERIOD_UNITS;
  const unit = draft.kind !== "last" && draft.unit === "day" ? "month" : draft.unit;
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <Select
          aria-label={`${label} period`}
          value={draft.kind}
          onChange={(e) => update({ ...draft, kind: e.target.value as Kind })}
          className="h-8 w-auto"
        >
          {KINDS.map(([k, name]) => (
            <option key={k} value={k}>
              {name}
            </option>
          ))}
        </Select>
        {draft.kind === "last" && (
          <Input
            type="number"
            min={1}
            max={1000}
            aria-label={`${label} count`}
            value={draft.n}
            onChange={(e) => update({ ...draft, n: e.target.value })}
            className="h-8 w-20"
          />
        )}
        {(draft.kind === "last" ||
          draft.kind === "this" ||
          draft.kind === "previous" ||
          draft.kind === "todate") && (
          <Select
            aria-label={`${label} unit`}
            value={unit}
            onChange={(e) => update({ ...draft, unit: e.target.value as LastUnit })}
            className="h-8 w-auto"
          >
            {units.map((u) => (
              <option key={u} value={u}>
                {draft.kind === "last" ? UNIT_NAMES[u] : u}
              </option>
            ))}
          </Select>
        )}
        {draft.kind === "range" && (
          <>
            <Input
              type="date"
              aria-label={`${label} from`}
              value={draft.start}
              onChange={(e) => update({ ...draft, start: e.target.value })}
              className="h-8 w-auto"
            />
            <Input
              type="date"
              aria-label={`${label} to`}
              value={draft.end}
              onChange={(e) => update({ ...draft, end: e.target.value })}
              className="h-8 w-auto"
            />
          </>
        )}
      </div>
      <p className="text-[11px] text-fg-3" aria-live="polite">
        {dates
          ? `Today this means ${datesLabel(dates, timeZone)}.`
          : "Choose a valid period (N from 1 to 1,000; a range starts before it ends)."}
      </p>
    </div>
  );
}

const periodKey = (p: Pick<ResolvedPeriod, "field" | "period">) =>
  JSON.stringify([p.field, p.period]);

/** Whether one block's parts (cells and totals) resolved each period to the same dates. */
export function selfConsistent(periods: ResolvedPeriod[]): boolean {
  const seen = new Map<string, string>();
  for (const p of periods) {
    const k = periodKey(p);
    const d = `${p.start}:${p.end}`;
    if ((seen.get(k) ?? d) !== d) return false;
    seen.set(k, d);
  }
  return true;
}

export function resultPeriods(results: Partial<Record<string, QueryResult>>): ResolvedPeriod[] {
  return Object.values(results).flatMap((r) => r?.resolvedPeriods ?? []);
}

type ViewPeriods = {
  /** The dates of the data on screen, one per field and period. */
  dates: ResolvedPeriod[];
  /** Whether results agree with the view's dates (dates the view hasn't seen yet agree). */
  agrees: (periods: ResolvedPeriod[]) => boolean;
  /** Record dates from results that agree. */
  adopt: (periods: ResolvedPeriod[]) => void;
  /** A result disagreed: recalculate every loaded block together. */
  disagree: () => void;
  /** Recalculation failed: show held results, not the disagreeing ones. */
  failed: boolean;
};

const ViewPeriodsContext = createContext<ViewPeriods | null>(null);
export const useViewPeriods = () => useContext(ViewPeriodsContext);

/**
 * Keeps one set of resolved dates for a report view (design D2). A result that resolved a period
 * to other dates is held back while every loaded block is re-queried as one batch; when that
 * batch lands, its dates replace the view's. If it fails, the earlier dates stay.
 */
export function ViewPeriodsProvider({
  children,
  generation,
  published,
  recalculate,
}: {
  children: ReactNode;
  /** Changes when a refresh publishes; its dates then replace the view's. */
  generation: string | null;
  published: ResolvedPeriod[];
  recalculate: () => Promise<unknown>;
}) {
  const [dates, setDates] = useState<Map<string, ResolvedPeriod>>(new Map());
  const [failed, setFailed] = useState(false);
  const running = useRef(false);
  const publishedRef = useRef(published);
  publishedRef.current = published;
  useEffect(() => {
    if (generation === null) return;
    setDates(new Map(publishedRef.current.map((p) => [periodKey(p), p])));
    setFailed(false);
  }, [generation]);
  const agrees = useCallback(
    (periods: ResolvedPeriod[]) =>
      periods.every((p) => {
        const seen = dates.get(periodKey(p));
        return !seen || (seen.start === p.start && seen.end === p.end);
      }),
    [dates],
  );
  const adopt = useCallback((periods: ResolvedPeriod[]) => {
    if (!periods.length) return;
    setDates((old) => {
      const fresh = periods.filter((p) => !old.has(periodKey(p)));
      if (!fresh.length) return old;
      const next = new Map(old);
      for (const p of fresh) next.set(periodKey(p), p);
      return next;
    });
  }, []);
  const recalc = useRef(recalculate);
  recalc.current = recalculate;
  const disagree = useCallback(() => {
    if (running.current || failed) return;
    running.current = true;
    recalc
      .current()
      .catch(() => setFailed(true))
      .finally(() => {
        running.current = false;
      });
  }, [failed]);
  const value = useMemo(
    () => ({ dates: [...dates.values()], agrees, adopt, disagree, failed }),
    [dates, agrees, adopt, disagree, failed],
  );
  return <ViewPeriodsContext.Provider value={value}>{children}</ViewPeriodsContext.Provider>;
}

/** "Order date: Last 30 days, 2026-10-30 to 2026-11-28 (Europe/London)" for each period. */
export function PeriodDates({
  dates,
  label,
}: {
  dates: ResolvedPeriod[];
  label: (id: string) => string;
}) {
  if (!dates.length) return null;
  return (
    <ul aria-label="Period dates" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-3">
      {dates.map((p) => (
        <li key={periodKey(p)}>
          <span className="font-medium text-fg-2">{label(p.field)}</span>:{" "}
          {parsePeriod(p.period)?.kind === "range" ? "Fixed range" : periodLabel(p.period)},{" "}
          {datesLabel(p, p.timeZone)}
        </li>
      ))}
    </ul>
  );
}
