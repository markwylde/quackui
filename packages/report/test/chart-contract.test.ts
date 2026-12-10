import { describe, expect, test } from "bun:test";
import {
  CHART_TEMPLATE_IDS,
  CHART_TEMPLATES,
  defaultChartConfig,
  ReportDefinitionReadSchema,
  ReportDefinitionSchema,
} from "@quackui/shared";
import {
  blockQueries,
  drillable,
  drillInto,
  fieldIndex,
  reduce,
  turnInto,
  validateReport,
} from "../src/index.ts";
import { model, report, specOf } from "./helpers.ts";

const slot = (id: string, field: string) => [{ id, field }];
const layout = { x: 16, y: 32, w: 480, h: 240 };

describe("versioned report charts", () => {
  test("versionless Legacy and v1 charts round-trip their distinct bindings", () => {
    const definition = report({
      blocks: [
        { id: "old", type: "chart", chart: "pie", category: "d:category", measures: ["m:qty"] },
        {
          id: "points",
          type: "chart",
          chart: "bubble",
          layout,
          chartConfig: {
            ...defaultChartConfig("orchid"),
            overrides: {
              animation: false,
              backgroundColor: null,
              xAxis: [{ id: "main-x", min: 0 }],
            },
          },
          bindings: {
            x: slot("position-x", "d:year"),
            y: slot("position-y", "m:qty"),
            pointId: slot("identity", "d:month"),
            split: slot("colour-split", "d:category"),
            size: slot("marker-size", "m:qty"),
          },
        },
      ],
    });

    expect(definition.blocks[0]).not.toHaveProperty("chartConfig");
    expect(definition.blocks[1]).toMatchObject({
      chart: "bubble",
      bindings: { pointId: slot("identity", "d:month"), split: slot("colour-split", "d:category") },
    });
    expect(ReportDefinitionReadSchema.parse(JSON.parse(JSON.stringify(definition)))).toEqual(
      definition,
    );
    expect(validateReport(definition, model)).toEqual([]);
    const chart = definition.blocks[1];
    if (!chart) throw new Error("Missing chart fixture");
    expect(specOf(blockQueries(chart, definition, model))).toMatchObject({
      dimensions: ["d:year", "d:month", "d:category"],
      measures: ["m:qty"],
      sort: [
        { field: "d:year", dir: "asc" },
        { field: "d:month", dir: "asc" },
        { field: "d:category", dir: "asc" },
      ],
    });
  });

  test("catalogue roles are unique and incomplete charts are saveable without querying", () => {
    expect(Object.keys(CHART_TEMPLATES)).toEqual([...CHART_TEMPLATE_IDS]);
    for (const template of Object.values(CHART_TEMPLATES)) {
      expect(new Set(template.roles.map(({ id }) => id)).size).toBe(template.roles.length);
      for (const role of template.roles) expect(role.max).toBeGreaterThanOrEqual(role.min);
    }
    const definition = report({
      blocks: [{ id: "map", type: "chart", chart: "map", chartConfig: defaultChartConfig() }],
    });
    const chart = definition.blocks[0];
    if (!chart) throw new Error("Missing map fixture");
    expect(validateReport(definition, model)).toEqual([]);
    expect(blockQueries(chart, definition, model)).toMatchObject({
      kind: "incomplete",
      needs: ["Region key", "Value", "a map asset"],
    });
  });

  test("checks role cardinality, distinct slot IDs, and additive hierarchy weights", () => {
    const definition = report({
      blocks: [
        {
          id: "tree",
          type: "chart",
          chart: "tree",
          chartConfig: defaultChartConfig(),
          bindings: {
            path: slot("same", "d:category"),
            weight: [
              { id: "same", field: "m:cust" },
              { id: "extra", field: "m:qty" },
            ],
          },
        },
      ],
    });
    expect(validateReport(definition, model).map((p) => p.code)).toEqual([
      "chart_role_count",
      "duplicate_chart_slot",
      "wrong_chart_role",
    ]);
  });

  test("duplicates and conversions explicitly preserve Legacy and use Automatic for a new chart", () => {
    const definition = report({
      blocks: [
        { id: "old", type: "chart", chart: "column", category: "d:year", measures: ["m:qty"] },
        { id: "table", type: "table", columns: ["d:year", "m:qty"] },
      ],
    });
    const [oldChart, table] = definition.blocks;
    if (!oldChart || !table) throw new Error("Missing conversion fixtures");
    const copied = reduce(definition, {
      type: "duplicate",
      id: oldChart.id,
      newId: "copy",
      layout,
    });
    expect(copied.blocks[0]).not.toHaveProperty("chartConfig");
    expect(copied.blocks.at(-1)).toMatchObject({
      id: "copy",
      chartConfig: defaultChartConfig("legacy"),
    });
    const fields = fieldIndex(model);
    expect(turnInto(oldChart, { type: "chart", chart: "line" }, fields).block).toMatchObject({
      chart: "line",
      chartConfig: defaultChartConfig("legacy"),
    });
    expect(turnInto(table, { type: "chart", chart: "column" }, fields).block).toMatchObject({
      chart: "column",
      chartConfig: defaultChartConfig(),
    });
  });

  test("specialized chart drill swaps the bound level and preserves its stable slot", () => {
    const def = report({
      blocks: [
        {
          id: "points",
          type: "chart",
          chart: "scatter",
          chartConfig: defaultChartConfig(),
          bindings: {
            x: slot("x", "d:month"),
            y: slot("y", "m:qty"),
            pointId: slot("observation", "d:year"),
          },
        },
      ],
    });
    const chart = def.blocks[0];
    if (chart?.type !== "chart") throw new Error("Missing scatter fixture");
    expect(drillable(chart, "m:qty", model, null)).toBeNull();
    const state = drillInto(
      null,
      chart,
      "d:year",
      2024,
      {
        "d:month": 7,
      },
      model,
    );
    expect(state?.steps[0]?.filters).toEqual([
      { field: "d:year", value: 2024 },
      { field: "d:month", value: 7 },
    ]);
    const query = blockQueries(chart, def, model, { drill: state });
    expect(query.block).toMatchObject({ bindings: { pointId: slot("observation", "d:quarter") } });
    expect(specOf(query)).toMatchObject({
      dimensions: ["d:month", "d:quarter"],
      filters: [
        { field: "d:year", op: "eq", values: [2024] },
        { field: "d:month", op: "eq", values: [7] },
      ],
    });
  });

  test("a category chart folds past Max categories through one planner query", () => {
    const def = report({
      blocks: [
        {
          type: "chart",
          id: "area",
          chart: "area",
          limit: 2,
          bindings: { category: slot("date", "d:day"), values: slot("value", "m:qty") },
          sort: [{ field: "m:qty", dir: "desc" }],
        },
      ],
    });
    const chart = def.blocks[0];
    if (!chart) throw new Error("Missing area fixture");
    const planned = blockQueries(chart, def, model);
    expect(specOf(planned)).toEqual({
      dimensions: ["d:day"],
      measures: ["m:qty"],
      filters: [],
      folds: [{ field: "d:day", count: 2 }],
      sort: [{ field: "m:qty", dir: "desc" }],
    });
    if (planned.kind !== "ready") throw new Error("Expected a query");
    expect(Object.keys(planned.specs)).toEqual(["main"]);
  });

  test("charts without a single category ask for all their data and keep a saved Max rows", () => {
    const def = report({
      blocks: [
        {
          type: "chart",
          id: "heat",
          chart: "heatmap",
          limit: 500,
          bindings: {
            x: slot("x", "d:year"),
            y: slot("y", "d:category"),
            values: slot("v", "m:qty"),
          },
        },
      ],
    });
    const chart = def.blocks[0];
    if (!chart) throw new Error("Missing heatmap fixture");
    const spec = specOf(blockQueries(chart, def, model));
    expect(spec).not.toHaveProperty("limit");
    expect(spec).not.toHaveProperty("folds");
    expect(validateReport(def, model).map(({ code }) => code)).not.toContain(
      "unsupported_chart_limit",
    );
  });

  test("split and complete-result templates reject Max rows", () => {
    const def = report({
      blocks: [
        { id: "candle", type: "chart", chart: "candlestick", limit: 2 },
        { id: "river", type: "chart", chart: "themeRiver", limit: 2 },
        {
          id: "area",
          type: "chart",
          chart: "area",
          limit: 2,
          bindings: { split: slot("s", "d:category") },
        },
      ],
    });
    expect(validateReport(def, model).map(({ code }) => code)).toEqual([
      "unsupported_chart_limit",
      "unsupported_chart_limit",
      "unsupported_chart_limit",
    ]);
  });

  test("keeps an unsupported chart's ID, title and layout on reads and rejects writes", () => {
    const unsupported = {
      blocks: [
        {
          id: "future",
          type: "chart",
          chart: "column",
          layout,
          title: "Future chart",
          chartConfig: { version: 999, templateRevision: 7, preset: "future" },
        },
        { id: "sibling", type: "table" },
      ],
    };
    const parsed = ReportDefinitionReadSchema.parse(unsupported);
    expect(parsed.blocks[0]).toMatchObject({
      type: "chart",
      id: "future",
      layout,
      title: "Future chart",
      unavailableChart: { reason: "configuration" },
    });
    expect(parsed.blocks[1]).toMatchObject({ type: "table", id: "sibling" });
    expect(ReportDefinitionSchema.safeParse(unsupported).success).toBe(false);
    expect(ReportDefinitionSchema.safeParse(parsed).success).toBe(false);
  });
});
