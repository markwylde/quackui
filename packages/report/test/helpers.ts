import {
  type BlockLayoutInput,
  BlockSchema,
  type DataBlock,
  type ModelDefinition,
  type QueryResult,
  type QuerySpec,
  type ReportDefinition,
  type ReportDefinitionInput,
  ReportDefinitionSchema,
  type ResultColumn,
} from "@quackui/shared";

export const block = (b: BlockLayoutInput): DataBlock =>
  BlockSchema.parse({ tabId: "tab1", layout: { x: 0, y: 0, w: 480, h: 240 }, ...b }) as DataBlock;
/** A report whose blocks are known to be data blocks. */
export type DataReport = ReportDefinition & { blocks: DataBlock[] };
export const report = (r: ReportDefinitionInput): DataReport =>
  ReportDefinitionSchema.parse(r) as DataReport;
export const anyReport = (r: ReportDefinitionInput): ReportDefinition =>
  ReportDefinitionSchema.parse(r);

/** A tiny model: date hierarchy year > quarter > month, category, two measures. */
export const model: ModelDefinition = (() => {
  const t = { alias: "s", schema: "main", table: "f" };
  const dim = (c: string, kind: "text" | "number" | "date" | "boolean" = "text") => ({
    id: `d:${c}`,
    label: c[0]?.toUpperCase() + c.slice(1),
    table: t,
    column: c,
    kind,
  });
  return {
    tables: [{ id: "t", ref: t, role: "fact", label: "F" }],
    dimensions: [
      dim("year", "number"),
      dim("quarter", "number"),
      dim("month", "number"),
      dim("category"),
      dim("day", "date"),
      dim("flag", "boolean"),
    ],
    measures: [
      {
        id: "m:qty",
        label: "Qty",
        table: t,
        column: "qty",
        aggregation: "sum",
        additivity: { kind: "additive" },
      },
      {
        id: "m:cust",
        label: "Customers",
        table: t,
        column: "c",
        aggregation: "count_distinct",
        additivity: { kind: "non_additive" },
      },
    ],
    joins: [],
    hierarchies: [
      {
        id: "h:cal",
        label: "Calendar",
        levels: ["d:year", "d:quarter", "d:month"],
        qualified: true,
      },
    ],
  } as ModelDefinition;
})();

export function result(
  columns: [string, ResultColumn["role"], ResultColumn["kind"]?][],
  rows: QueryResult["rows"],
  truncated = false,
): QueryResult {
  return {
    columns: columns.map(([id, role, kind]) => ({
      id,
      label: id,
      role,
      kind: kind ?? "number",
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

export const specOf = (q: { kind: string; specs?: { main: QuerySpec } }) => {
  if (q.kind !== "ready" || !q.specs) throw new Error(`not ready: ${JSON.stringify(q)}`);
  return q.specs.main;
};
