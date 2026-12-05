import { expect, test } from "bun:test";
import type { Calculation, DataBlock } from "@quackui/shared";
import { analyticNotes, blockQueries, reportFieldIndex, validateBlock } from "../src/index.ts";
import { block, model, report, specOf } from "./helpers.ts";

const calc = (id: string, formula: string, label: string): Calculation => ({
  id,
  role: "measure",
  formula,
  label,
});
const running = calc("rc:run", "running_total([m:qty], [d:year])", "Cumulative");
const share = calc("rc:share", "percent_of_total([m:qty], [d:year])", "Share");
const rank = calc("rc:rank", "rank([m:qty])", "Rank");
const calculations = [running, share, rank];
const label = (id: string) =>
  calculations.find((c) => c.id === id)?.label ??
  model.dimensions.find((d) => d.id === id)?.label ??
  id;

const notesFor = (b: Parameters<typeof block>[0], section?: string) => {
  const r = report({
    calculations,
    tabs: [{ id: "tab", name: "Tab", ...(section ? { section: { field: section } } : {}) }],
    blocks: [{ tabId: "tab", ...b } as never],
  });
  const dataBlock = r.blocks[0] as DataBlock;
  return analyticNotes(dataBlock, specOf(blockQueries(dataBlock, r, model)), model, label);
};

test("a chart without the along dimension says so", () => {
  expect(
    notesFor({
      id: "c",
      type: "chart",
      chart: "column",
      category: "d:category",
      measures: ["rc:run"],
    }),
  ).toEqual(["Cumulative (running total) needs Year in this chart, so it is empty."]);
});

test("no note when the block has the dimension, or for functions without one", () => {
  expect(
    notesFor({ id: "t", type: "table", columns: ["d:year", "d:category", "rc:run", "rc:rank"] }),
  ).toEqual([]);
  expect(
    notesFor({
      id: "x",
      type: "crosstab",
      rows: ["d:category"],
      columns: ["d:year"],
      measures: ["rc:share"],
    }),
  ).toEqual([]);
});

test("the tab's section dimension counts as present", () => {
  expect(
    notesFor({ id: "t", type: "table", columns: ["d:category", "rc:share"] }, "d:year"),
  ).toEqual([]);
  expect(notesFor({ id: "t", type: "table", columns: ["d:category", "rc:share"] })).toEqual([
    "Share (percent of total) needs Year in this table, so it is empty.",
  ]);
});

test("a KPI can't show the dimension", () => {
  expect(notesFor({ id: "k", type: "kpi", measure: "rc:run" })).toEqual([
    "Cumulative (running total) needs Year, which a KPI can't show, so it is empty.",
  ]);
});

test("a block filter on an analytic calculation is a problem", () => {
  const r = report({ calculations, blocks: [] });
  const fields = reportFieldIndex(model, r);
  expect(fields.get("rc:rank")).toMatchObject({ role: "measure", analytic: true });
  const problems = validateBlock(
    block({
      id: "t",
      type: "table",
      columns: ["d:category", "rc:rank"],
      filters: [{ field: "rc:rank", op: "lte", values: [3] }],
    }),
    fields,
  );
  expect(problems).toEqual([
    {
      code: "filter_field",
      message: "Rank compares rows of the result, so it can't be filtered on",
      itemId: "rc:rank",
      blockId: "t",
    },
  ]);
});
