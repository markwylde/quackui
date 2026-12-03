import { afterEach, describe, expect, test } from "bun:test";
import type { ModelDefinition, ModelTable, VersionSource } from "@quackui/shared";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildFolders, FieldTree, nestBySourceDir } from "@/components/model/FieldTree";

afterEach(() => {
  cleanup();
  for (const k of Object.keys(localStorage))
    if (k.startsWith("quackui.fields.")) localStorage.removeItem(k);
});

const table = (alias: string, label: string, role: ModelTable["role"] = "dimension") => ({
  ref: { alias, schema: "main", table: alias },
  label,
  role,
});
const dim = (alias: string, id: string, label: string) => ({
  id,
  label,
  kind: "text" as const,
  table: { alias, schema: "main", table: alias },
  column: "c",
});
const def = (aliases: [string, string][]) =>
  ({
    tables: aliases.map(([a, l]) => table(a, l)),
    dimensions: aliases.map(([a, l]) => dim(a, `d:${a}`, `${l} name`)),
    measures: [],
    joins: [],
    hierarchies: [],
  }) as unknown as ModelDefinition;
const src = (
  alias: string,
  sourcePath: string,
  sourceLocation: "data" | "uploads" = "data",
): VersionSource => ({
  alias,
  sourceId: `id-${alias}`,
  sourceName: sourcePath.split("/").at(-1) as string,
  fingerprint: "f",
  sourceLocation,
  sourcePath,
});

const lake = def([
  ["be", "BE companies"],
  ["lu", "LU companies"],
  ["geo", "Geocodes"],
  ["mine", "Mine"],
]);
const lakeSources = [
  src("be", "lake/silver/dnb/country=BE/companies.parquet"),
  src("lu", "lake/gold/company/country=LU/companies.parquet"),
  src("geo", "lake/silver/dnb/country=BE/geocodes.parquet"),
  src("mine", "abc/mine.duckdb", "uploads"),
];

const shape = (n: ReturnType<typeof nestBySourceDir>, depth = 0): string[] => [
  ...n.dirs.flatMap((d) => [`${"  ".repeat(depth)}${d.name}/`, ...shape(d, depth + 1)]),
  ...n.folders.map((f) => `${"  ".repeat(depth)}${f.label}`),
];

describe("field folders by source directory", () => {
  test("nest table folders under their files' directories", () => {
    expect(shape(nestBySourceDir(buildFolders(lake), lakeSources))).toEqual([
      "lake/",
      "  gold/",
      "    company/",
      "      country=LU/",
      "        LU companies",
      "  silver/",
      "    dnb/",
      "      country=BE/",
      "        BE companies",
      "        Geocodes",
      "uploads/",
      "  Mine",
    ]);
  });

  test("leave out directories every table shares", () => {
    const sources = lakeSources.slice(0, 3);
    const tree = nestBySourceDir(
      buildFolders(
        def([
          ["be", "BE"],
          ["lu", "LU"],
          ["geo", "Geo"],
        ]),
      ),
      sources,
    );
    expect(shape(tree)).toEqual([
      "gold/",
      "  company/",
      "    country=LU/",
      "      LU",
      "silver/",
      "  dnb/",
      "    country=BE/",
      "      BE",
      "      Geo",
    ]);
    expect(tree.dirs[0]?.key).toBe("dir:gold");
  });

  test("one directory, or no source paths, keeps the flat list", () => {
    const flat = def([
      ["r", "Retail"],
      ["w", "Web"],
    ]);
    const one = [src("r", "samples/retail.duckdb"), src("w", "samples/web.duckdb")];
    expect(shape(nestBySourceDir(buildFolders(flat), one))).toEqual(["Retail", "Web"]);
    expect(shape(nestBySourceDir(buildFolders(flat)))).toEqual(["Retail", "Web"]);
    const old = one.map(({ sourceLocation: _l, sourcePath: _p, ...rest }) => rest);
    expect(shape(nestBySourceDir(buildFolders(flat), old))).toEqual(["Retail", "Web"]);
  });

  test("the pane shows directory folders that collapse and are remembered", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<FieldTree definition={lake} sources={lakeSources} stateKey="m1" />);
    const buttons = () =>
      screen.getAllByRole("button", { expanded: true }).map((b) => b.textContent?.trim());
    expect(buttons()).toEqual([
      "lake/",
      "gold/",
      "company/",
      "country=LU/",
      "LU companies",
      "silver/",
      "dnb/",
      "country=BE/",
      "BE companies",
      "Geocodes",
      "uploads/",
      "Mine",
    ]);
    await user.click(screen.getByRole("button", { name: "silver/" }));
    expect(screen.queryByRole("button", { name: "dnb/" })).toBeNull();
    expect(screen.queryByText("Geocodes name")).toBeNull();
    unmount();
    render(<FieldTree definition={lake} sources={lakeSources} stateKey="m1" />);
    expect(screen.getByRole("button", { name: "silver/" }).getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(screen.getByText("LU companies name")).toBeTruthy();
  });
});
