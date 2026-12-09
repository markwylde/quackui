import type { DataBlock, QueryResult } from "@quackui/shared";

type Cut = Pick<QueryResult, "truncated" | "rows" | "limitedPartitions" | "folds">;

/**
 * Whether the server's row limit cut a block's main result. A table's own Max rows is its query's
 * limit, so stopping there is not a cut. A crosstab's Max rows applies to the grid, never to the
 * query. A partitioned (sectioned) query tells the two apart itself. A folded chart query has no
 * limit, so any cut is the server's; a chart result without folds (a run stored before
 * charts-cut-off-data) keeps the old test, so a top N stopped at its own Max rows still draws.
 */
export function cutByServer(block: DataBlock, main: Cut): boolean {
  if (!main.truncated) return false;
  if (main.limitedPartitions) return true;
  if (main.folds) return true;
  if (block.type === "crosstab" || block.type === "kpi") return true;
  return block.limit === undefined || main.rows.length !== block.limit;
}

/** Whether a main result, or one section's share of it, may lack rows for any reason. */
export const isCut = (main: Pick<QueryResult, "truncated" | "limitedPartitions">): boolean =>
  main.truncated || !!main.limitedPartitions?.length;

/** Whether the block's own Max rows cut its main result (in any section, when partitioned). */
export function cutByMaxRows(block: DataBlock, main: Cut): boolean {
  if (main.limitedPartitions) return main.limitedPartitions.length > 0;
  return main.truncated && !cutByServer(block, main);
}
