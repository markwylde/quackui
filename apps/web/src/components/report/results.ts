import type { BlockSpecs } from "@quackui/report";
import type { QueryResult, QuerySpec } from "@quackui/shared";
import { type QueryClient, useQueries } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ApiError, api } from "@/lib/api";

export { formatValue } from "@quackui/report";

export type PreviewScope = { docId: string; generation: string; modelVersion: number };
export const reportPreviewKey = (docId: string) => ["report-preview", docId] as const;

/** `reportId` names the report the query is for; it doesn't change the result, so not the key. */
export function previewOptions(
  modelId: string,
  spec: QuerySpec,
  scope?: PreviewScope,
  reportId?: string,
) {
  return {
    queryKey: scope
      ? [...reportPreviewKey(scope.docId), scope.generation, modelId, scope.modelVersion, spec]
      : ["query", modelId, spec],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      api.runQuery(modelId, spec, {
        cache: scope ? "refresh" : "use",
        signal,
        ...(reportId ? { reportId } : {}),
      }),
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

/** Runs several blocks' queries; null specs run nothing. Blocks asking the same share a query. */
export function useBlocksResults(
  modelId: string,
  blocks: (BlockSpecs | null)[],
  scope?: PreviewScope,
  reportId?: string,
): BlockResults[] {
  const lists = blocks.map((specs) => (specs ? queryParts(specs) : []));
  const at = new Map<string, number>();
  const specs: QuerySpec[] = [];
  const indexes = lists.map((entries) =>
    entries.map(([, spec]) => {
      const key = JSON.stringify(spec);
      const seen = at.get(key) ?? specs.push(spec) - 1;
      at.set(key, seen);
      return seen;
    }),
  );
  const qs = useQueries({
    queries: specs.map((spec) => previewOptions(modelId, spec, scope, reportId)),
  });
  return lists.map((entries, b) => {
    const own = (i: number) => qs[indexes[b]?.[i] ?? -1];
    return {
      ...collectResults(entries, own),
      refetch: () => {
        for (const i of entries.keys()) if (own(i)?.error) void own(i)?.refetch();
      },
    };
  });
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
    case "query_out_of_memory":
    case "column_masked":
      return { message: `${err.message}.` };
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
