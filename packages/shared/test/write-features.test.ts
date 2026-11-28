import { expect, test } from "bun:test";
import { writeFeaturesUsed } from "../src/index.ts";

test("only field references to model calculations need the calculations feature", () => {
  const blocks = (extra: object) => ({
    filters: [],
    blocks: [{ id: "t", type: "table", columns: ["d:a"], ...extra }],
  });
  expect(writeFeaturesUsed(blocks({ columns: ["mc:margin"] }))).toEqual(["calculations"]);
  expect(writeFeaturesUsed(blocks({ sort: [{ field: "mc:margin", dir: "asc" }] }))).toEqual([
    "calculations",
  ]);
  // Titles and filter values that happen to start with mc: are text, not references.
  expect(writeFeaturesUsed(blocks({ title: "mc: totals" }))).toEqual([]);
  expect(
    writeFeaturesUsed({
      blocks: [],
      filters: [{ id: "f", field: "d:a", op: "in", values: ["mc:1234"] }],
    }),
  ).toEqual([]);
});
