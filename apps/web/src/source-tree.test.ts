import { describe, expect, test } from "bun:test";
import type { Source } from "@quackui/shared";
import {
  ancestorsOf,
  buildSourceTree,
  readCollapsed,
  type SourceTreeRow,
  sourceGroups,
  UPLOADS_FOLDER,
  writeCollapsed,
} from "./lib/source-tree";

let n = 0;
const source = (relativePath: string, over: Partial<Source> = {}): Source => {
  n += 1;
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    name: relativePath.split("/").at(-1) as string,
    location: "data",
    format: "duckdb",
    relativePath,
    sizeBytes: 100,
    status: "ready",
    error: null,
    fingerprint: "f",
    tableCount: 1,
    lastScannedAt: null,
    introspectedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...over,
  };
};

const lake = [
  source("silver/dnb/country=BE/be_prepared_dnb.parquet", { sizeBytes: 300 }),
  source("gold/company/country=LU/lu_gold_company.parquet"),
  source("top.duckdb"),
  source("silver/dnb/country=BE/be_geocodes_dnb.parquet", { sizeBytes: 200 }),
  source("report/bronze_profile/src_dnb_worldbase.parquet", { status: "missing" }),
  source("uploads/in-data.duckdb"),
  source("aaaa/mine.duckdb", { location: "uploads", name: "mine.duckdb" }),
];

const show = (rows: SourceTreeRow[]) =>
  rows.map((r) =>
    r.kind === "folder"
      ? `${"  ".repeat(r.depth)}${r.name}/ ${r.count} ${r.sizeBytes}${r.expanded ? "" : " +"}`
      : `${"  ".repeat(r.depth)}${r.source.name}`,
  );

describe("source tree", () => {
  test("nests directories, keeps top-level files, and puts uploads last in their own folder", () => {
    const tree = buildSourceTree(lake, { collapsed: new Set() });
    expect(show(tree.rows)).toEqual([
      "gold/ 1 100",
      "  company/ 1 100",
      "    country=LU/ 1 100",
      "      lu_gold_company.parquet",
      "report/ 1 100",
      "  bronze_profile/ 1 100",
      "    src_dnb_worldbase.parquet",
      "silver/ 2 500",
      "  dnb/ 2 500",
      "    country=BE/ 2 500",
      "      be_geocodes_dnb.parquet",
      "      be_prepared_dnb.parquet",
      "uploads/ 1 100",
      "  in-data.duckdb",
      "top.duckdb",
      "uploads/ 1 100",
      "  mine.duckdb",
    ]);
    const ids = tree.rows.filter((r) => r.kind === "folder").map((r) => r.id);
    expect(ids).toContain("folder:data/uploads");
    expect(ids.at(-1)).toBe(UPLOADS_FOLDER);
    expect(tree.folders.get("folder:data/silver/dnb")?.path).toBe("data/silver/dnb/");
    expect(tree.folders.get(UPLOADS_FOLDER)?.path).toBe("uploads/");
  });

  test("sorts names naturally and ignores case", () => {
    const tree = buildSourceTree(
      [source("b/x10.parquet"), source("B2/x.parquet"), source("b/X2.parquet"), source("a.db")],
      { collapsed: new Set() },
    );
    expect(show(tree.rows)).toEqual([
      "b/ 2 200",
      "  X2.parquet",
      "  x10.parquet",
      "B2/ 1 100",
      "  x.parquet",
      "a.db",
    ]);
  });

  test("sizes treat null as zero, and a folder with no known size shows none", () => {
    const tree = buildSourceTree(
      [
        source("a/one.db", { sizeBytes: null }),
        source("a/b/two.db", { sizeBytes: 50 }),
        source("c/three.db", { sizeBytes: null }),
      ],
      { collapsed: new Set() },
    );
    expect(tree.folders.get("folder:data/a")).toMatchObject({ count: 2, sizeBytes: 50 });
    expect(tree.folders.get("folder:data/c")).toMatchObject({ count: 1, sizeBytes: null });
  });

  test("collapsed folders hide their contents but keep every source reachable", () => {
    const tree = buildSourceTree(lake, { collapsed: new Set(["folder:data/silver"]) });
    expect(show(tree.rows)).toContain("silver/ 2 500 +");
    expect(show(tree.rows).some((r) => r.includes("dnb/") || r.includes("be_"))).toBe(false);
    expect(tree.sourceIds).toHaveLength(lake.length);
    const hidden = lake[0] as Source;
    expect(tree.sourceIds).toContain(hidden.id);
    expect(ancestorsOf(tree, hidden.id)).toEqual([
      "folder:data/silver",
      "folder:data/silver/dnb",
      "folder:data/silver/dnb/country=BE",
    ]);
    expect(ancestorsOf(tree, "folder:data/silver/dnb")).toEqual(["folder:data/silver"]);
  });

  test("filtering keeps matches and their folders, expanded, counting matches only", () => {
    const collapsed = new Set(["folder:data/silver"]);
    const tree = buildSourceTree(lake, { collapsed, query: "geocodes" });
    expect(show(tree.rows)).toEqual([
      "silver/ 1 200",
      "  dnb/ 1 200",
      "    country=BE/ 1 200",
      "      be_geocodes_dnb.parquet",
    ]);
    expect([...collapsed]).toEqual(["folder:data/silver"]);
  });

  test("filtering matches folder paths too", () => {
    const tree = buildSourceTree(lake, { collapsed: new Set(), query: "country=BE" });
    expect(tree.sourceIds).toHaveLength(2);
    expect(
      buildSourceTree(lake, { collapsed: new Set(), query: "mine" }).rows.map((r) => r.id),
    ).toEqual([UPLOADS_FOLDER, (lake[6] as Source).id]);
  });

  test("collapsed state is saved per user", () => {
    writeCollapsed("u1", new Set(["folder:data/silver"]));
    expect([...readCollapsed("u1")]).toEqual(["folder:data/silver"]);
    expect(readCollapsed("u2").size).toBe(0);
    expect(readCollapsed(undefined).size).toBe(0);
    writeCollapsed("u1", new Set());
    expect(localStorage.getItem("quackui.sources.collapsed.u1")).toBeNull();
    localStorage.setItem("quackui.sources.collapsed.u1", "not json");
    expect(readCollapsed("u1").size).toBe(0);
    localStorage.removeItem("quackui.sources.collapsed.u1");
  });

  test("groups sources by their directory path, in tree order", () => {
    const groups = sourceGroups(lake);
    expect(groups.map((g) => [g.label, g.sources.map((s) => s.name)])).toEqual([
      ["data/gold/company/country=LU/", ["lu_gold_company.parquet"]],
      ["data/report/bronze_profile/", ["src_dnb_worldbase.parquet"]],
      ["data/silver/dnb/country=BE/", ["be_geocodes_dnb.parquet", "be_prepared_dnb.parquet"]],
      ["data/uploads/", ["in-data.duckdb"]],
      ["data/", ["top.duckdb"]],
      ["uploads/", ["mine.duckdb"]],
    ]);
    // A folder with files and subfolders gets one group for its own files.
    const mixed = sourceGroups([source("a/x.db"), source("a/b/y.db")]);
    expect(mixed.map((g) => g.label)).toEqual(["data/a/b/", "data/a/"]);
    expect(sourceGroups([])).toEqual([]);
  });
});
