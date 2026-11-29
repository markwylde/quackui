import { MASK, type QueryResult } from "@quackui/shared";

/** Whether any of the results has values withheld by column security. */
export const hasMasked = (results: Iterable<QueryResult | undefined>): boolean => {
  for (const r of results) if (r?.columns.some((c) => c.masked)) return true;
  return false;
};

/**
 * A result as it is shown: masked values are "•••" rather than blank. A chart draws nothing for
 * a masked measure, so only its text dimensions change.
 */
export function maskResult(result: QueryResult, use: "cells" | "chart" = "cells"): QueryResult {
  const at = result.columns.flatMap((c, i) =>
    c.masked && (use === "cells" || (c.role === "dimension" && c.kind === "text")) ? [i] : [],
  );
  if (!at.length) return result;
  return {
    ...result,
    rows: result.rows.map((row) => {
      const out = [...row];
      for (const i of at) out[i] = MASK;
      return out;
    }),
  };
}

/** Every part of a block's results, as shown. */
export function maskResults<T extends Partial<Record<string, QueryResult>>>(
  results: T,
  use: "cells" | "chart" = "cells",
): T {
  if (!hasMasked(Object.values(results))) return results;
  return Object.fromEntries(
    Object.entries(results).map(([k, r]) => [k, r && maskResult(r, use)]),
  ) as T;
}
