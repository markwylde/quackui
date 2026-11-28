import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoxplotChart, CandlestickChart, ScatterChart } from "echarts/charts";
import { DatasetComponent, GridComponent, TransformComponent } from "echarts/components";
import { type EChartsCoreOption, init, use } from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { fixtureFrom, makeDb, query, sampleModel } from "../../../packages/query/test/fixtures.ts";

use([
  BoxplotChart,
  CandlestickChart,
  ScatterChart,
  DatasetComponent,
  GridComponent,
  TransformComponent,
  SVGRenderer,
]);

const field = (table: string, column: string) => `d:prepared.main.${table}.${column}`;
const chartBudget = 2_000;
const date = field("observations", "day");
const id = field("observations", "id");
const statFields = {
  boxplot: ["low", "q1", "median", "q3", "high"],
  candlestick: ["open", "close", "low", "high"],
};

function groupFirstColumn(rows: unknown[][]): Map<unknown, unknown[][]> {
  const groups = new Map<unknown, unknown[][]>();
  for (const row of rows) {
    const group = groups.get(row[0]);
    if (group) group.push(row);
    else groups.set(row[0], [row]);
  }
  return groups;
}

async function withFixture(
  run: (fixture: Awaited<ReturnType<typeof fixtureFrom>>) => Promise<void>,
) {
  const root = mkdtempSync(join(tmpdir(), "quackui-chart-grain-"));
  const db = join(root, "prepared.duckdb");
  try {
    await makeDb(db, [
      `CREATE TABLE observations (
        day DATE, id VARCHAR, low INTEGER, q1 INTEGER, median INTEGER, q3 INTEGER,
        high INTEGER, open INTEGER, close INTEGER
      )`,
      `INSERT INTO observations VALUES
        ('2025-01-01', 'a', 1, 2, 3, 4, 5, 2, 4),
        ('2025-01-01', 'a', 1, 2, 3, 4, 5, 2, 4),
        ('2025-01-02', 'b', 1, 2, 3, 4, 6, 2, 4),
        ('2025-01-02', 'b', 1, 2, 3, 4, 7, 2, 4),
        ('2025-01-03', 'c', 1, 2, 3, 4, 5, 2, 4),
        ('2025-01-03', 'd', 1, 2, 3, 4, 5, 2, 4)`,
      `INSERT INTO observations
        SELECT DATE '2026-01-01' + i::INTEGER, 'bulk-' || i, 1, 2, 3, 4, 5, 2, 4
        FROM range(2001) t(i)`,
      "CREATE TABLE points (id VARCHAR, x INTEGER, y INTEGER, size INTEGER)",
      "INSERT INTO points VALUES ('a', 1, 3, 2), ('b', 1, 3, 4), ('c', 2, 4, 7)",
    ]);
    await run(await fixtureFrom(root, { prepared: db }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function renderSvg(option: EChartsCoreOption): string {
  const chart = init(null, undefined, { renderer: "svg", ssr: true, width: 480, height: 320 });
  try {
    chart.setOption({ animation: false, grid: {}, ...option });
    return chart.renderToSVGString();
  } finally {
    chart.dispose();
  }
}

describe("ECharts query grain feasibility", () => {
  test("prepared statistics preserve same-key and different-key ambiguities", async () => {
    await withFixture(async (fixture) => {
      for (const [type, columns] of Object.entries(statFields)) {
        const dimensions = [date, id, ...columns.map((column) => field("observations", column))];
        const result = await query(fixture, {
          dimensions,
          filters: [{ field: date, op: "lt", values: ["2026-01-01"] }],
        });
        expect(result.truncated).toBe(false);
        const byDate = groupFirstColumn(result.rows);
        expect(byDate.get("2025-01-01")).toHaveLength(1);
        expect(byDate.get("2025-01-02")?.map((row) => row[1])).toEqual(["b", "b"]);
        expect(byDate.get("2025-01-03")?.map((row) => row[1])).toEqual(["c", "d"]);

        // Only a category with a single returned observation can be rendered and drilled.
        const complete = [...byDate.values()].filter((rows) => rows.length === 1).flat();
        const categories = complete.map(([day]) => day);
        const data = complete.map((row) => row.slice(2));
        expect(categories).toEqual(["2025-01-01"]);
        expect(data).toEqual(type === "boxplot" ? [[1, 2, 3, 4, 5]] : [[2, 4, 1, 5]]);
        const svg = renderSvg({
          xAxis: { type: "category", data: categories },
          yAxis: {},
          series: [
            {
              type,
              data,
              itemStyle: { color: "#195f97", color0: "#195f97", borderColor: "#195f97" },
            },
          ],
        });
        expect(svg).toMatch(/<path[^>]*(?:fill|stroke)="#195f97"/);

        const all = await query(fixture, { dimensions });
        const truncated = await query(fixture, { dimensions }, 1);
        const isComplete = (r: typeof all) => !r.truncated && r.rows.length <= chartBudget;
        expect(isComplete(result)).toBe(true);
        expect(all.truncated).toBe(false);
        expect(all.rows.length).toBe(2006);
        expect(isComplete(all)).toBe(false);
        expect(truncated.rows).toHaveLength(1);
        expect(truncated.truncated).toBe(true);
        expect(isComplete(truncated)).toBe(false);
      }
    });
  });

  test("mixed numeric roles group by dimensions, and dataset filters and sorts retain typed provenance", async () => {
    await withFixture(async (fixture) => {
      const x = field("points", "x");
      const identity = field("points", "id");
      const y = `${field("points", "y")}~avg`;
      const size = `${field("points", "size")}~sum`;
      const grouped = await query(fixture, { dimensions: [x], measures: [y, size] });
      expect(grouped.rows).toEqual([
        [1, 3, 6],
        [2, 4, 7],
      ]);
      const points = await query(fixture, { dimensions: [x, identity], measures: [y, size] });
      expect(points.rows).toEqual([
        [1, "a", 3, 2],
        [1, "b", 3, 4],
        [2, "c", 4, 7],
      ]);
      const source = points.rows.map(([px, , py, weight], index) => [px, py, weight, index]);
      const rendered = new Map<number, number[]>();
      const svg = renderSvg({
        xAxis: {},
        yAxis: {},
        dataset: [
          { dimensions: ["x", "y", "size", "row"], source },
          { transform: { type: "filter", config: { dimension: "size", gte: 4 } } },
          {
            fromDatasetIndex: 1,
            transform: { type: "sort", config: { dimension: "size", order: "desc" } },
          },
        ],
        series: [
          {
            type: "scatter",
            datasetIndex: 2,
            encode: { x: "x", y: "y" },
            symbolSize: (value: number[], params: { dataIndex: number }) => {
              rendered.set(params.dataIndex, value);
              return value[2];
            },
          },
        ],
      });
      expect(svg).toContain("<path");
      expect([...rendered]).toEqual([
        [0, [2, 4, 7, 2]],
        [1, [1, 3, 4, 1]],
      ]);
      const provenance = rendered.get(1)?.[3];
      if (typeof provenance !== "number") throw new Error("Expected transformed provenance");
      const selected = points.rows[provenance]?.[0];
      expect(typeof selected).toBe("number");
      if (typeof selected !== "number") throw new Error("Expected numeric provenance");
      const drill = await query(fixture, {
        dimensions: [x, identity],
        measures: [size],
        filters: [{ field: x, op: "eq", values: [selected] }],
      });
      expect(drill.rows).toEqual([
        [1, "a", 2],
        [1, "b", 4],
      ]);
    });
  });

  test("a related-dimension distinct count is an ECharts reading at the planner's grain", async () => {
    const fixture = await sampleModel();
    const brand = "d:retail.main.dim_product.brand";
    const email = "d:retail.main.dim_customer.email";
    const filters = [{ field: "d:retail.main.dim_date.year", op: "eq" as const, values: [2025] }];
    const details = await query(fixture, { dimensions: [brand, email], filters });
    const counts = await query(fixture, {
      dimensions: [brand],
      measures: [`${email}~count_distinct`],
      filters,
    });
    expect(details.truncated).toBe(false);
    expect(counts.truncated).toBe(false);
    const expected = [...groupFirstColumn(details.rows)].map(([name, rows]) => [
      name,
      new Set(rows.map((row) => row[1]).filter((value) => value !== null)).size,
    ]);
    expect(expected.find(([name]) => name === "Arcwave")).toEqual(["Arcwave", 8]);
    expect(counts.rows).toEqual(expected);
    const rendered = new Map<number, unknown[]>();
    const labels = new Map<number, string>();
    const svg = renderSvg({
      xAxis: { type: "category" },
      yAxis: {},
      dataset: { dimensions: ["brand", "count"], source: counts.rows },
      series: [
        {
          type: "scatter",
          encode: { x: "brand", y: "count" },
          label: {
            show: true,
            formatter: ({ dataIndex, value }: { dataIndex: number; value: unknown[] }) => {
              const text = String(value[1]);
              labels.set(dataIndex, text);
              return text;
            },
          },
          symbolSize: (value: unknown[], params: { dataIndex: number }) => {
            rendered.set(params.dataIndex, value);
            return 8;
          },
        },
      ],
    });
    expect(svg).toContain("<path");
    expect([...rendered.values()]).toEqual(expected);
    expect([...labels.values()].sort()).toEqual(expected.map((row) => String(row[1])).sort());
  });
});
