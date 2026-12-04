import { expect, test } from "bun:test";
import { describeContext, filterText } from "../src/index.ts";
import { report } from "./helpers.ts";

const label = (id: string) => ({ "d:category": "Brand" })[id] ?? id;

test("a filter that ignores case says so; others read as before", () => {
  const f = { field: "d:category", op: "contains" as const, values: ["abc"] };
  expect(filterText(f, label)).toBe("Brand contains abc");
  expect(filterText({ ...f, ignoreCase: false }, label)).toBe("Brand contains abc");
  expect(filterText({ ...f, ignoreCase: true }, label)).toBe("Brand contains abc (any case)");
  expect(filterText({ ...f, op: "starts_with", ignoreCase: true }, label)).toBe(
    "Brand starts with abc (any case)",
  );
});

test("export facts carry the case setting of filters and of answered and defaulted prompts", () => {
  const contains = { field: "d:category", op: "contains" as const, ignoreCase: true };
  const def = report({
    filters: [
      { id: "f", ...contains, values: ["abc"] },
      { id: "p", ...contains, values: ["def"], prompt: { label: "Brand?", required: false } },
      {
        id: "old",
        field: "d:category",
        op: "contains",
        values: ["x"],
        prompt: { label: "Old", required: false },
      },
    ],
    blocks: [],
  });
  const labels = { fields: { "d:category": "Brand" }, prompts: {} };
  expect(describeContext(def, { p: ["ghi"] }, labels)).toEqual([
    { label: "Filter", value: "Brand contains abc (any case)" },
    { label: "Prompt: Brand?", value: "Brand contains ghi (any case)" },
    { label: "Prompt: Old", value: "Brand contains x" },
  ]);
  expect(describeContext(def, {}, labels)[1]).toEqual({
    label: "Prompt: Brand?",
    value: "Brand contains def (any case)",
  });
});

test("export facts list each sending block's selection", () => {
  const rect = { x: 0, y: 0, w: 480, h: 240 };
  const def = report({
    blocks: [
      { id: "c", type: "chart", category: "d:category", crossFilter: true, layout: rect },
      { id: "t", type: "table", columns: ["d:year"], layout: rect },
    ],
  });
  const labels = { fields: { "d:category": "Brand", "d:year": "Year" }, prompts: {} };
  const selections = {
    c: [
      { field: "d:category", value: "Toys" },
      { field: "d:year", value: 2024 },
    ],
    t: [{ field: "d:year", value: 2023 }],
  };
  expect(
    describeContext(def, {}, labels, { selections, blockTitle: (id) => `Block ${id}` }),
  ).toEqual([{ label: "Selection: Block c", value: "Brand is Toys, Year is 2024" }]);
});
