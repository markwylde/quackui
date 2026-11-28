import type { BlockSpecs } from "@quackui/report";
import type {
  ColumnFormat,
  QueryResult,
  QuerySpec,
  ResultColumn,
  ResultValue,
} from "@quackui/shared";
import { type QueryClient, useQueries } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ApiError, api } from "@/lib/api";

const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

const numberFormats = new Map<string, Intl.NumberFormat>();
function numberFormat(key: string, opts: Intl.NumberFormatOptions): Intl.NumberFormat {
  let f = numberFormats.get(key);
  if (!f) {
    f = new Intl.NumberFormat(undefined, opts);
    numberFormats.set(key, f);
  }
  return f;
}
const MONTH = new Intl.DateTimeFormat(undefined, {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** A value with a column's chosen format, or null when the format doesn't apply to it. */
function withFormat(v: ResultValue, format: ColumnFormat): string | null {
  if (format.kind === "date") {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
    if (format.unit === "year") return v.slice(0, 4);
    if (format.unit === "day") return v.slice(0, 10);
    return MONTH.format(new Date(`${v.slice(0, 10)}T00:00:00Z`));
  }
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if (!Number.isFinite(n)) return null;
  const d = format.decimals;
  if (format.kind === "percent")
    return numberFormat(`p${d}`, {
      style: "percent",
      minimumFractionDigits: d,
      maximumFractionDigits: d,
    }).format(n);
  return numberFormat(`n${d}${format.thousands}`, {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
    useGrouping: format.thousands,
  }).format(n);
}

/** A value as shown in a table or crosstab cell. */
/** Measures get digit grouping; dimension numbers (years, codes) are shown as they are. */
export function formatValue(
  v: ResultValue | undefined,
  kind?: ResultColumn["kind"],
  role: ResultColumn["role"] = "measure",
  /** A table column's chosen format; values it doesn't fit show as usual. */
  format?: ColumnFormat,
): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (format) {
    const t = withFormat(v, format);
    if (t !== null) return t;
  }
  if (typeof v === "number" && kind !== "date" && role === "measure") return NUMBER.format(v);
  return String(v);
}

export type PreviewScope = { docId: string; generation: string; modelVersion: number };
export const reportPreviewKey = (docId: string) => ["report-preview", docId] as const;

export function previewOptions(modelId: string, spec: QuerySpec, scope?: PreviewScope) {
  return {
    queryKey: scope
      ? [...reportPreviewKey(scope.docId), scope.generation, modelId, scope.modelVersion, spec]
      : ["query", modelId, spec],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      api.runQuery(modelId, spec, { cache: scope ? "refresh" : "use", signal }),
    staleTime: 5 * 60_000,
    retry: false as const,
  };
}

export type SpecName = keyof BlockSpecs;
export type BlockState = {
  status: "pending" | "error" | "success";
  error: unknown;
  results: Partial<Record<SpecName, QueryResult>>;
};
type BlockResults = BlockState & {
  refetch: () => void;
};

export const queryParts = (specs: BlockSpecs) => Object.entries(specs) as [SpecName, QuerySpec][];
export const pendingBlock: BlockState = { status: "pending", error: null, results: {} };

function collectResults(
  entries: [SpecName, QuerySpec][],
  read: (index: number) => { data?: QueryResult; error?: unknown } | undefined,
): BlockState {
  const results: BlockState["results"] = {};
  for (const [i, [name]] of entries.entries()) {
    const state = read(i);
    if (state?.error) return { status: "error", error: state.error, results: {} };
    if (state?.data) results[name] = state.data;
  }
  return Object.keys(results).length === entries.length
    ? { status: "success", error: null, results }
    : pendingBlock;
}

export function readBlockPreview(
  qc: QueryClient,
  modelId: string,
  specs: BlockSpecs,
  scope?: PreviewScope,
): BlockState {
  const entries = queryParts(specs);
  return collectResults(entries, (i) => {
    const part = entries[i];
    if (part)
      return qc.getQueryState<QueryResult>(previewOptions(modelId, part[1], scope).queryKey);
  });
}

/** Runs a block's queries; null specs run nothing. */
export function useBlockResults(
  modelId: string,
  specs: BlockSpecs | null,
  scope?: PreviewScope,
): BlockResults {
  const entries = specs ? queryParts(specs) : [];
  const qs = useQueries({
    queries: entries.map(([, spec]) => previewOptions(modelId, spec, scope)),
  });
  return {
    ...collectResults(entries, (i) => qs[i]),
    refetch: () => {
      for (const q of qs) if (q.error) void q.refetch();
    },
  };
}

/** A value that follows `value` after it has been stable for `ms`. */
export function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    if (ms <= 0) {
      setV(value);
      return;
    }
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return [ms <= 0 ? value : v, setV] as const;
}

export type BlockError = {
  message: string;
  details?: string[];
  retry?: boolean;
  modelLink?: boolean;
};

/** What a failed query means for the person looking at the block. */
export function describeError(err: unknown, label: (id: string) => string): BlockError {
  if (!(err instanceof ApiError))
    return { message: "The block could not load its data.", retry: true };
  switch (err.code) {
    case "invalid_query":
      return {
        message: "This block can't be computed:",
        details: err.problems.map((p) =>
          p.itemId ? p.message.replaceAll(p.itemId, label(p.itemId)) : p.message,
        ),
      };
    case "model_needs_review":
      return { message: "The model needs review before its reports can run.", modelLink: true };
    case "source_not_ready":
      return { message: `A source of this model isn't ready: ${err.message}`, modelLink: true };
    case "query_timeout":
      return { message: "The query took too long. Try again, or add filters.", retry: true };
    case "busy":
      return { message: "The server is busy. Try again in a moment.", retry: true };
    case "query_too_large":
      return { message: "The result is too large. Add filters or a top N." };
    case "row_security_unreachable":
      return {
        message:
          "Your data access can’t be applied to this block’s fields, so it isn’t shown. Ask an admin about row security on this model.",
      };
    case "row_security_invalid":
      return {
        message:
          "Your data access rules no longer match this model, so this block isn’t shown. An admin needs to update row security.",
      };
    default:
      return { message: err.message || "The block could not load its data.", retry: true };
  }
}
