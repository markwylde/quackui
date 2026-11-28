import {
  type BlockLayoutInput,
  BlockSchema,
  type DataBlock,
  type QueryResult,
  type ResultColumn,
} from "@quackui/shared";

export const block = (b: BlockLayoutInput): DataBlock =>
  BlockSchema.parse({ tabId: "tab1", layout: { x: 0, y: 0, w: 480, h: 240 }, ...b }) as DataBlock;

type Col = [id: string, role: ResultColumn["role"], kind?: ResultColumn["kind"], label?: string];

export function result(columns: Col[], rows: QueryResult["rows"], truncated = false): QueryResult {
  return {
    columns: columns.map(([id, role, kind, label]) => ({
      id,
      label: label ?? id,
      role,
      kind: kind ?? (role === "measure" ? "number" : "text"),
      type: "X",
    })),
    rows,
    rowCount: rows.length,
    truncated,
    sql: "",
    params: [],
    durationMs: 1,
    cached: false,
    modelVersion: 1,
    ranAt: "2026-01-01T00:00:00Z",
  };
}
