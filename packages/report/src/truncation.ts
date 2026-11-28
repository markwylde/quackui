import type { Block, QueryResult } from "@quackui/shared";

/**
 * Whether the server's row limit cut a block's main result. A table or chart's own Max rows is its
 * query's limit, so stopping there is not a cut. A crosstab's Max rows applies to the grid, never
 * to the query.
 */
export function cutByServer(block: Block, main: Pick<QueryResult, "truncated" | "rows">): boolean {
  if (!main.truncated) return false;
  return block.type === "crosstab" || block.limit === undefined || main.rows.length !== block.limit;
}
