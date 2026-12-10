import { describe, expect, test } from "bun:test";
import {
  applyFolderMap,
  assignSourceKeys,
  canonicalJson,
  compareFolderPaths,
  compareNames,
  exportReportDefinition,
  imagesOf,
  importReportDefinition,
  normaliseDefinition,
  reportKey,
  sourceKeyName,
} from "../src/definitions.ts";

describe("canonicalJson", () => {
  test("sorts keys at every depth, keeps array order, drops undefined", () => {
    const text = canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: undefined } });
    expect(text).toBe(
      '{\n  "a": {\n    "d": [\n      3,\n      {\n        "y": 2,\n        "z": 1\n      }\n    ]\n  },\n  "b": 1\n}\n',
    );
  });

  test("is the same for the same value whatever the key order", () => {
    expect(canonicalJson({ x: 1, y: [1, 2] })).toBe(canonicalJson({ y: [1, 2], x: 1 }));
  });

  test("orders by code point, not locale", () => {
    expect(Object.keys(JSON.parse(canonicalJson({ b: 1, B: 1, a: 1, é: 1 })))).toEqual([
      "B",
      "a",
      "b",
      "é",
    ]);
  });
});

describe("names", () => {
  test("compare ignoring case, then exactly", () => {
    expect(["b", "B", "a", "A"].sort(compareNames)).toEqual(["A", "a", "B", "b"]);
  });

  test("folder paths compare name by name, shorter first", () => {
    const paths = [["Shared", "b"], ["Shared"], ["Shared", "A"]];
    expect(paths.sort(compareFolderPaths)).toEqual([["Shared"], ["Shared", "A"], ["Shared", "b"]]);
  });

  test("report keys ignore case", () => {
    expect(reportKey(["Shared", "Finance"], "Sales", "Monthly")).toBe(
      reportKey(["shared", "FINANCE"], "sales", "MONTHLY"),
    );
  });

  test("report keys can't be confused by names with separators", () => {
    expect(reportKey(["F"], "a|b", "c")).not.toBe(reportKey(["F"], "a", "b|c"));
    expect(reportKey(["a/b"], "m", "n")).not.toBe(reportKey(["a", "b"], "m", "n"));
  });
});

describe("source keys", () => {
  test("name a source by data path, upload file name or Postgres name", () => {
    expect(sourceKeyName("data", "finance/sales.duckdb", "sales.duckdb")).toBe(
      "finance/sales.duckdb",
    );
    expect(sourceKeyName("uploads", "0b0e…/q3.csv", "q3.csv")).toBe("q3.csv");
    expect(sourceKeyName("postgres", "warehouse", "warehouse")).toBe("warehouse");
  });

  test("two sources with one name get #2", () => {
    const keys = assignSourceKeys([
      { id: "u1", kind: "uploads", path: "q3.csv" },
      { id: "d1", kind: "data", path: "q3.csv" },
      { id: "u2", kind: "uploads", path: "q3.csv" },
      { id: "u1", kind: "uploads", path: "q3.csv" },
      { id: "u3", kind: "uploads", path: "q3.csv" },
    ]);
    expect([...keys]).toEqual([
      ["u1", "uploads:q3.csv"],
      ["d1", "data:q3.csv"],
      ["u2", "uploads:q3.csv#2"],
      ["u3", "uploads:q3.csv#3"],
    ]);
  });
});

describe("applyFolderMap", () => {
  const map = [
    { from: ["Shared"], to: ["Staging"] },
    { from: ["Shared", "Finance"], to: ["Finance"] },
    { from: ["Shared", "Fin"], to: ["X"] },
  ];

  test("longest prefix wins", () => {
    expect(applyFolderMap(["Shared", "Finance", "Monthly"], map)).toEqual(["Finance", "Monthly"]);
    expect(applyFolderMap(["Shared", "Sales"], map)).toEqual(["Staging", "Sales"]);
  });

  test("whole names only", () => {
    expect(applyFolderMap(["Shared", "Finance"], [{ from: ["Shared", "Fin"], to: ["X"] }])).toEqual(
      ["Shared", "Finance"],
    );
  });

  test("ignores case", () => {
    expect(
      applyFolderMap(["Shared", "Finance"], [{ from: ["shared", "finance"], to: ["S"] }]),
    ).toEqual(["S"]);
  });

  test("no match keeps the path", () => {
    expect(applyFolderMap(["Other"], map)).toEqual(["Other"]);
  });
});

describe("report references", () => {
  const ref = { folder: ["Shared"], model: "Sales", name: "Detail" };
  const stored = {
    tabs: [{ id: "t", name: "Page" }],
    blocks: [
      { id: "a", type: "table", drillThrough: { report: "r-detail" } },
      { id: "b", type: "table", drillThrough: { report: "r-gone" } },
      { id: "c", type: "table", drillThrough: { columns: ["d:x"] } },
      { id: "i", type: "image", imageId: "img-1", alt: "Logo" },
    ],
  };

  test("export names targets, drops dangling ones and image ids", () => {
    const out = exportReportDefinition(stored, (id) => (id === "r-detail" ? ref : null));
    expect(out.blocks).toEqual([
      { id: "a", type: "table", drillThrough: { report: ref } },
      { id: "b", type: "table" },
      { id: "c", type: "table", drillThrough: { columns: ["d:x"] } },
      { id: "i", type: "image", alt: "Logo" },
    ]);
  });

  test("import resolves names, keeps matching pictures, reports what it can't", () => {
    const bundled = exportReportDefinition(stored, (id) =>
      id === "r-detail" ? ref : id === "r-gone" ? { ...ref, name: "Gone" } : null,
    );
    const out = importReportDefinition(
      { ...bundled, blocks: [...(bundled.blocks as object[]), { id: "j", type: "image" }] },
      (r) => (r.name === "Detail" ? "new-detail" : null),
      new Map([["i", "img-1"]]),
    );
    expect(out.definition.blocks).toEqual([
      { id: "a", type: "table", drillThrough: { report: "new-detail" } },
      { id: "b", type: "table" },
      { id: "c", type: "table", drillThrough: { columns: ["d:x"] } },
      { id: "i", type: "image", alt: "Logo", imageId: "img-1" },
      { id: "j", type: "image", imageId: null },
    ]);
    expect(out.unresolved).toEqual([{ blockId: "b", ref: { ...ref, name: "Gone" } }]);
    expect(out.emptyImages).toEqual(["j"]);
  });

  test("imagesOf reads pictures by block id", () => {
    expect([...imagesOf(stored)]).toEqual([["i", "img-1"]]);
    expect([...imagesOf(null)]).toEqual([]);
  });
});

test("normaliseDefinition treats an empty calculations list as none", () => {
  expect(normaliseDefinition({ a: 1, calculations: [] } as object)).toEqual({ a: 1 });
  expect(normaliseDefinition({ a: 1, calculations: [1] })).toEqual({ a: 1, calculations: [1] });
});
