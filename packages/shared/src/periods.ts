/**
 * Relative date periods: one string token per period, resolved to an inclusive pair of
 * calendar dates from "today" in an IANA time zone. Pure and browser-safe; the browser
 * preview and the server share it.
 *
 * Tokens: `today`, `yesterday`, `this:<unit>`, `previous:<unit>`, `todate:<unit>`,
 * `last:<n>:<unit|day>` and `range:<YYYY-MM-DD>:<YYYY-MM-DD>`. Weeks start on Monday.
 */

export const PERIOD_UNITS = ["week", "month", "quarter", "year"] as const;
export type PeriodUnit = (typeof PERIOD_UNITS)[number];
export const LAST_UNITS = ["day", ...PERIOD_UNITS] as const;
export type LastUnit = (typeof LAST_UNITS)[number];
export const MAX_LAST_N = 1000;

export type Period =
  | { kind: "today" }
  | { kind: "yesterday" }
  | { kind: "this" | "previous" | "todate"; unit: PeriodUnit }
  | { kind: "last"; n: number; unit: LastUnit }
  | { kind: "range"; start: string; end: string };

export type ResolvedDates = { start: string; end: string };

/** One resolved period filter, as stated on results and recorded on runs. */
export type ResolvedPeriod = ResolvedDates & { field: string; period: string; timeZone: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isIsoDate(v: unknown): v is string {
  if (typeof v !== "string" || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

const isUnit = (u: string | undefined): u is PeriodUnit =>
  (PERIOD_UNITS as readonly string[]).includes(u ?? "");
const isLastUnit = (u: string | undefined): u is LastUnit =>
  (LAST_UNITS as readonly string[]).includes(u ?? "");

/** Parse a period token; null when it is not one. */
export function parsePeriod(token: unknown): Period | null {
  if (typeof token !== "string" || token.length > 40) return null;
  if (token === "today" || token === "yesterday") return { kind: token };
  const parts = token.split(":");
  const [head, a, b] = parts;
  if ((head === "this" || head === "previous" || head === "todate") && parts.length === 2)
    return isUnit(a) ? { kind: head, unit: a } : null;
  if (head === "last" && parts.length === 3) {
    if (!/^[1-9]\d{0,3}$/.test(a ?? "")) return null;
    const n = Number(a);
    return n <= MAX_LAST_N && isLastUnit(b) ? { kind: "last", n, unit: b } : null;
  }
  if (head === "range" && parts.length === 3 && isIsoDate(a) && isIsoDate(b) && a <= b)
    return { kind: "range", start: a, end: b };
  return null;
}

export function formatPeriod(p: Period): string {
  switch (p.kind) {
    case "today":
    case "yesterday":
      return p.kind;
    case "last":
      return `last:${p.n}:${p.unit}`;
    case "range":
      return `range:${p.start}:${p.end}`;
    default:
      return `${p.kind}:${p.unit}`;
  }
}

export const isPeriodToken = (v: unknown): v is string => parsePeriod(v) !== null;

/** Whether `zone` is an IANA time zone this runtime knows. */
export function isValidTimeZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone || zone.length > 100) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The calendar date at `instant` in `zone` (default UTC), as YYYY-MM-DD. */
export function todayIn(instant: Date, zone = "UTC"): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year").padStart(4, "0")}-${get("month")}-${get("day")}`;
}

// Calendar arithmetic on UTC midnights; no zones involved past `todayIn`.
const toDate = (s: string) => new Date(`${s}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const ymd = (y: number, m: number, d: number) => iso(new Date(Date.UTC(y, m, d)));
const addDays = (s: string, n: number) => {
  const d = toDate(s);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
};

/** First day of the unit containing `day`, shifted by `offset` whole units. */
function unitStart(day: string, unit: PeriodUnit, offset = 0): string {
  const d = toDate(day);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  switch (unit) {
    case "week": {
      const monday = addDays(day, -((d.getUTCDay() + 6) % 7));
      return addDays(monday, 7 * offset);
    }
    case "month":
      return ymd(y, m + offset, 1);
    case "quarter":
      return ymd(y, m - (m % 3) + 3 * offset, 1);
    case "year":
      return ymd(y + offset, 0, 1);
  }
}

/** Resolve a period against `today` (YYYY-MM-DD). Both ends are included. */
export function resolvePeriodOn(period: Period, today: string): ResolvedDates {
  switch (period.kind) {
    case "today":
      return { start: today, end: today };
    case "yesterday": {
      const y = addDays(today, -1);
      return { start: y, end: y };
    }
    case "this":
      return {
        start: unitStart(today, period.unit),
        end: addDays(unitStart(today, period.unit, 1), -1),
      };
    case "previous":
      return {
        start: unitStart(today, period.unit, -1),
        end: addDays(unitStart(today, period.unit), -1),
      };
    case "todate":
      return { start: unitStart(today, period.unit), end: today };
    case "last":
      if (period.unit === "day") return { start: addDays(today, 1 - period.n), end: today };
      return {
        start: unitStart(today, period.unit, -period.n),
        end: addDays(unitStart(today, period.unit), -1),
      };
    case "range":
      return { start: period.start, end: period.end };
  }
}

/** Resolve a token at `instant` in `zone`; null when the token is invalid. */
export function resolvePeriod(token: string, instant: Date, zone = "UTC"): ResolvedDates | null {
  const p = parsePeriod(token);
  return p ? resolvePeriodOn(p, todayIn(instant, zone)) : null;
}

/** How a derived period moves its base back (kpi-tiles D3). */
export const SHIFTS = ["prior", "yearago"] as const;
export type Shift = (typeof SHIFTS)[number];

/** A period, or one derived from it: the period before, or the same period a year earlier. */
export type QueryPeriod = Period | { kind: "shifted"; shift: Shift; base: Period };

/**
 * Parse a token the query engine accepts: any period token, or `prior:<token>` /
 * `yearago:<token>`. Only the engine uses this; saved filters and pickers use `parsePeriod`.
 */
export function parseQueryPeriod(token: unknown): QueryPeriod | null {
  if (typeof token !== "string") return null;
  for (const shift of SHIFTS) {
    const prefix = `${shift}:`;
    if (!token.startsWith(prefix)) continue;
    const base = parsePeriod(token.slice(prefix.length));
    return base ? { kind: "shifted", shift, base } : null;
  }
  return parsePeriod(token);
}

/** The token for `base` shifted back: the period before, or a year earlier. */
export const shiftedToken = (base: string, shift: Shift): string => `${shift}:${base}`;

const daysBetween = (a: string, b: string) =>
  Math.round((toDate(b).getTime() - toDate(a).getTime()) / 86_400_000);

/** `day` moved by `months` whole months, the day clamped to the target month's end. */
function addMonths(day: string, months: number): string {
  const d = toDate(day);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + months;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return ymd(y, m, Math.min(d.getUTCDate(), last));
}

const UNIT_MONTHS: Record<Exclude<PeriodUnit, "week">, number> = { month: 1, quarter: 3, year: 12 };

/** `day` moved back `n` of `unit`. */
function back(day: string, unit: LastUnit, n: number): string {
  if (unit === "day") return addDays(day, -n);
  if (unit === "week") return addDays(day, -7 * n);
  return addMonths(day, -UNIT_MONTHS[unit] * n);
}

const isWeekly = (p: Period) => "unit" in p && p.unit === "week";

/** Resolve a query period against `today`; a shifted one resolves its base on a shifted day. */
export function resolveQueryPeriodOn(period: QueryPeriod, today: string): ResolvedDates {
  if (period.kind !== "shifted") return resolvePeriodOn(period, today);
  const { base, shift } = period;
  if (base.kind === "range") {
    if (shift === "yearago")
      return { start: addMonths(base.start, -12), end: addMonths(base.end, -12) };
    const days = daysBetween(base.start, base.end) + 1;
    return { start: addDays(base.start, -days), end: addDays(base.end, -days) };
  }
  if (shift === "yearago")
    return resolvePeriodOn(base, isWeekly(base) ? addDays(today, -364) : addMonths(today, -12));
  switch (base.kind) {
    case "today":
    case "yesterday":
      return resolvePeriodOn(base, addDays(today, -1));
    case "last":
      return resolvePeriodOn(base, back(today, base.unit, base.n));
    default:
      return resolvePeriodOn(base, back(today, base.unit, 1));
  }
}

/** Resolve a query token at `instant` in `zone`; null when the token is invalid. */
export function resolveQueryPeriod(
  token: string,
  instant: Date,
  zone = "UTC",
): ResolvedDates | null {
  const p = parseQueryPeriod(token);
  return p ? resolveQueryPeriodOn(p, todayIn(instant, zone)) : null;
}

const UNIT_LABEL: Record<LastUnit, [string, string]> = {
  day: ["day", "days"],
  week: ["week", "weeks"],
  month: ["month", "months"],
  quarter: ["quarter", "quarters"],
  year: ["year", "years"],
};

/** Human label: "Last 30 days", "This month", "Year to date", "2026-01-01 to 2026-03-31". */
export function periodLabel(token: string): string {
  const q = parseQueryPeriod(token);
  if (q?.kind === "shifted") {
    const base = periodLabel(formatPeriod(q.base));
    return q.shift === "prior" ? `${base}, period before` : `${base}, a year earlier`;
  }
  const p = parsePeriod(token);
  if (!p) return token;
  switch (p.kind) {
    case "today":
      return "Today";
    case "yesterday":
      return "Yesterday";
    case "this":
      return `This ${p.unit}`;
    case "previous":
      return `Previous ${p.unit}`;
    case "todate":
      return `${p.unit[0]?.toUpperCase()}${p.unit.slice(1)} to date`;
    case "last":
      return `Last ${p.n} ${UNIT_LABEL[p.unit][p.n === 1 ? 0 : 1]}`;
    case "range":
      return `${p.start} to ${p.end}`;
  }
}

/** "2026-11-22 to 2026-11-28 (Europe/London)", or one date when both ends match. */
export function datesLabel(d: ResolvedDates, zone?: string): string {
  const dates = d.start === d.end ? d.start : `${d.start} to ${d.end}`;
  return zone ? `${dates} (${zone})` : dates;
}

/** Report feature names a client must declare to save reports using them (design D6). */
export const WRITE_FEATURES = [
  "relativeDates",
  "calculations",
  "conditionalFormatting",
  "reportContent",
  "caseInsensitiveFilters",
  "valueFormats",
  "kpiTiles",
  "crossFilters",
  "drillThrough",
] as const;
export type WriteFeature = (typeof WRITE_FEATURES)[number];
