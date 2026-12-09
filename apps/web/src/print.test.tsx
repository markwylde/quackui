import { afterEach, describe, expect, test } from "bun:test";
import {
  type Block,
  type QueryResult,
  type RenderPayload,
  type ReportDefinition,
  ReportDefinitionSchema,
} from "@quackui/shared";
import { act, cleanup, render, within } from "@testing-library/react";
import { PRINT_MAX_ROWS, printSections, tableHeight } from "./components/print/layout";
import { PrintLayout } from "./components/print/PrintLayout";
import { printReport } from "./components/print/print";
import { pendingParts, waitForPrintReady } from "./components/print/ready";
import { installRender } from "./render/render";

afterEach(() => cleanup());

const conditional = await Bun.file(new URL("./conditional.css", import.meta.url)).text();
const styles = await Bun.file(new URL("./styles.css", import.meta.url)).text();

const col = (id: string, label: string, role: "dimension" | "measure", kind = "text") =>
  ({ id, label, role, kind, type: "VARCHAR" }) as QueryResult["columns"][number];

const resultOf = (columns: QueryResult["columns"], rows: QueryResult["rows"]): QueryResult => ({
  columns,
  rows,
  rowCount: rows.length,
  truncated: false,
  sql: "x",
  params: [],
  durationMs: 1,
  cached: false,
  modelVersion: 1,
  ranAt: "2026-11-28T09:30:00.000Z",
});

const labels = { "d:cat": "Category", "d:year": "Year", "m:qty": "Quantity" };

function definition(blocks: unknown[], mode: "free" | "grid" = "free"): ReportDefinition {
  return ReportDefinitionSchema.parse({ layout: { mode, snap: false }, filters: [], blocks });
}

function payload(
  def: ReportDefinition,
  blocks: RenderPayload["blocks"],
  over: Partial<RenderPayload> = {},
): RenderPayload {
  return {
    title: "Sales overview",
    source: "live",
    producedAt: "2026-11-28T09:30:00.000Z",
    facts: [],
    periods: [],
    notices: [],
    definition: def,
    blocks,
    labels,
    maxRows: PRINT_MAX_ROWS,
    assets: {},
    ...over,
  };
}

const tableBlock = (over: Record<string, unknown> = {}) => ({
  id: "t",
  type: "table",
  title: "By category",
  columns: ["d:cat", "m:qty"],
  layout: { x: 0, y: 0, w: 1120, h: 400 },
  ...over,
});
const tableRows = (n: number) =>
  resultOf(
    [col("d:cat", "Category", "dimension"), col("m:qty", "Quantity", "measure", "number")],
    Array.from({ length: n }, (_, i) => [`Item ${i + 1}`, i + 1]),
  );

describe("Print layout", () => {
  test("the first page header names the report, its data time, facts, periods and notices", () => {
    const def = definition([tableBlock()]);
    const { container } = render(
      <PrintLayout
        payload={payload(
          def,
          { t: { status: "ok", results: { main: tableRows(2) } } },
          {
            facts: [
              { label: "Prompt: Year", value: "Year is 2024" },
              { label: "Filter", value: "Category is Toys" },
              { label: "Drill: By category", value: "Year: 2024 > Q2" },
            ],
            periods: [
              {
                field: "d:year",
                period: "previous:month",
                timeZone: "Europe/London",
                start: "2026-10-01",
                end: "2026-10-31",
              },
            ],
            notices: [
              { code: "pdf_row_limit", message: "Only the first 2,000 rows of “Big” are shown." },
            ],
            rowScope: "limited",
          },
        )}
      />,
    );
    const header = container.querySelector("header") as HTMLElement;
    expect(within(header).getByRole("heading", { level: 1, name: "Sales overview" })).toBeTruthy();
    expect(within(header).getByText(/^Data computed/)).toBeTruthy();
    expect(header.querySelector("time")?.textContent).toMatch(/2026/);
    expect(header.querySelector("time")?.textContent).not.toContain("T09:30");
    expect(header.querySelector("time")?.getAttribute("dateTime")).toBe("2026-11-28T09:30:00.000Z");
    const facts = within(header).getByLabelText("Report facts");
    expect(within(facts).getByText("Prompt: Year:")).toBeTruthy();
    expect(within(facts).getByText("Year is 2024")).toBeTruthy();
    expect(within(facts).getByText("Category is Toys")).toBeTruthy();
    expect(within(facts).getByText("Year: 2024 > Q2")).toBeTruthy();
    expect(within(header).getByLabelText("Period dates").textContent).toContain("Year");
    const notices = within(header).getByLabelText("Notices");
    expect(notices.textContent).toContain("Data is limited");
    expect(notices.textContent).toContain("Only the first 2,000 rows of “Big” are shown.");
    // Always light, whatever the window's theme, and nothing from the app around it.
    expect(container.querySelector(".quackui-print-root")).toBeTruthy();
    expect(container.querySelector("[role=tablist], nav")).toBeNull();
  });

  test("a run printout says its data was recorded", () => {
    const def = definition([tableBlock()]);
    const { container } = render(<PrintLayout payload={payload(def, {}, { source: "run" })} />);
    expect(container.textContent).toContain("Run data recorded");
    expect(within(container).getByRole("region", { name: "By category" }).textContent).toContain(
      "No data for this block.",
    );
  });

  test("table headers repeat on every printed page and rows never split", () => {
    const def = definition([tableBlock()]);
    const { container } = render(
      <PrintLayout
        payload={payload(def, { t: { status: "ok", results: { main: tableRows(3) } } })}
      />,
    );
    const table = container.querySelector("table.print-table") as HTMLTableElement;
    const head = table.querySelector("thead") as HTMLElement;
    expect(
      within(head)
        .getAllByRole("columnheader")
        .map((th) => th.textContent),
    ).toEqual(["Category", "Quantity"]);
    expect(table.querySelectorAll("tbody tr")).toHaveLength(3);
    // The print stylesheet makes the header a repeating group and keeps rows whole.
    expect(styles).toMatch(/\.print-table thead \{\s*display: table-header-group;/);
    expect(styles).toMatch(/\.print-table tr,[^{]*\{\s*break-inside: avoid;/);
  });

  test("conditional formatting prints as the viewer shows it, in light colours", () => {
    const rules = [{ id: "r1", op: "gte", values: [1], tone: "positive", icon: "up", note: "Big" }];
    const def = definition([
      tableBlock({ columns: ["d:cat", { field: "m:qty", conditional: { rules } }] }),
      {
        id: "x",
        type: "crosstab",
        rows: ["d:cat"],
        measures: ["m:qty"],
        measureFormats: { "m:qty": { rules, scale: { scheme: "blue" } } },
        totals: { rows: false, columns: false, grand: true },
        layout: { x: 0, y: 500, w: 1120, h: 300 },
      },
    ]);
    const main = tableRows(3);
    const grand = resultOf([col("m:qty", "Quantity", "measure", "number")], [[99]]);
    const { container } = render(
      <PrintLayout
        payload={payload(def, {
          t: { status: "ok", results: { main } },
          x: { status: "ok", results: { main, grand } },
        })}
      />,
    );
    const cells = [...container.querySelectorAll<HTMLElement>("td[data-rule=r1]")];
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) {
      expect(cell.querySelector('[data-icon="up"]')).toBeTruthy();
      expect(cell.textContent).toContain("(Big)");
      expect(cell.getAttribute("style")).toContain("--cf-positive-fill");
    }
    expect(conditional).toContain(".quackui-print-root {\n  --cf-positive-fill: #d7efdf;");
  });

  test("every returned row of a paged table is printed", () => {
    const def = definition([tableBlock({ pageSize: 25 })]);
    const { container } = render(
      <PrintLayout
        payload={payload(def, { t: { status: "ok", results: { main: tableRows(300) } } })}
      />,
    );
    const rows = container.querySelectorAll("table.print-table tbody tr");
    expect(rows).toHaveLength(300);
    expect(rows[299]?.textContent).toContain("Item 300");
    expect(container.textContent).not.toContain("left out");
    expect(container.querySelector("[aria-label='Table pages']")).toBeNull();
  });

  test("a table stopped by its own Max rows is not called incomplete; a server cut is", () => {
    const main = { ...tableRows(10), truncated: true };
    const text = (limit?: number) => {
      const { container, unmount } = render(
        <PrintLayout
          payload={payload(definition([tableBlock({ limit })]), {
            t: { status: "ok", results: { main } },
          })}
        />,
      );
      const out = container.textContent;
      unmount();
      return out;
    };
    expect(text(10)).not.toContain("Data incomplete");
    expect(text(50)).toContain("Data incomplete");
    expect(text()).toContain("Data incomplete");
  });

  test("rows past the PDF row limit are left out and the printout says how many", () => {
    const def = definition([tableBlock()]);
    const { container } = render(
      <PrintLayout
        payload={payload(def, { t: { status: "ok", results: { main: tableRows(2500) } } })}
      />,
    );
    const rows = container.querySelectorAll("table.print-table tbody tr");
    expect(rows).toHaveLength(2000);
    expect(rows[1999]?.textContent).toContain("Item 2000");
    expect(container.textContent).toContain(
      "500 rows left out: only the first 2,000 rows of a table are shown.",
    );
  });

  test("the row limit counts rows the server already cut from the payload", () => {
    const def = definition([tableBlock()]);
    const main = { ...tableRows(10), rowCount: 15 };
    const { container } = render(
      <PrintLayout
        payload={payload(def, { t: { status: "ok", results: { main } } }, { maxRows: 10 })}
      />,
    );
    expect(container.querySelectorAll("table.print-table tbody tr")).toHaveLength(10);
    expect(container.textContent).toContain("5 rows left out");
  });

  test("a crosstab wider than the page is split by columns with the row headers repeated", () => {
    const years = Array.from({ length: 40 }, (_, i) => 1990 + i);
    const cats = ["Toys", "Home", "Garden"];
    const main = resultOf(
      [
        col("d:cat", "Category", "dimension"),
        col("d:year", "Year", "dimension", "number"),
        col("m:qty", "Quantity", "measure", "number"),
      ],
      cats.flatMap((c, ci) => years.map((y) => [c, y, 1_000_000 + ci * 1000 + y])),
    );
    const def = definition([
      {
        id: "x",
        type: "crosstab",
        title: "Quantity by year",
        rows: ["d:cat"],
        columns: ["d:year"],
        measures: ["m:qty"],
        layout: { x: 0, y: 0, w: 1120, h: 300 },
      },
    ]);
    const { container } = render(
      <PrintLayout payload={payload(def, { x: { status: "ok", results: { main } } })} />,
    );
    const segments = [...container.querySelectorAll<HTMLTableElement>("table[data-segment]")];
    expect(segments.length).toBeGreaterThan(1);
    const shownYears: string[] = [];
    for (const table of segments) {
      const head = table.querySelector("thead") as HTMLElement;
      // Each segment repeats the row header and every row's label.
      expect(head.querySelector("th")?.textContent).toBe("Category");
      expect(
        [...table.querySelectorAll("tbody th[scope=row]")].map((th) => th.textContent),
      ).toEqual(cats);
      shownYears.push(
        ...[...head.querySelectorAll("th")].slice(1).map((th) => th.textContent ?? ""),
      );
      expect(table.querySelector("caption")?.textContent).toMatch(/^Columns \d+–\d+ of 40/);
    }
    // Every column value appears exactly once across the segments.
    expect(shownYears).toEqual(years.map(String));
    // A wide crosstab flows full width after its band.
    expect(container.querySelector("[data-print-flow]")).toBeTruthy();
  });

  test("an unavailable block states why instead of drawing nothing", () => {
    const def = definition([tableBlock()]);
    const { container } = render(
      <PrintLayout
        payload={payload(def, {
          t: { status: "unavailable", message: "This block failed: boom." },
        })}
      />,
    );
    expect(within(container).getByRole("region", { name: "By category" }).textContent).toContain(
      "This block failed: boom.",
    );
  });
});

describe("Print tabs, sections and content", () => {
  const image = "7b0d1c2e-0000-4000-8000-000000000001";
  const def = ReportDefinitionSchema.parse({
    tabs: [
      { id: "tab1", name: "Cover" },
      { id: "tab2", name: "Detail", section: { field: "d:cat", dir: "asc" } },
    ],
    blocks: [
      {
        id: "n",
        tabId: "tab1",
        type: "text",
        markdown: "## Notes\n\n<b>raw</b>",
        layout: { x: 0, y: 0, w: 400, h: 100 },
      },
      {
        id: "i",
        tabId: "tab1",
        type: "image",
        imageId: image,
        alt: "Logo",
        layout: { x: 400, y: 0, w: 200, h: 100 },
      },
      tableBlock({ tabId: "tab2", columns: ["d:year", "m:qty"] }),
    ],
  });
  const sectionData = (n: number) =>
    resultOf(
      [
        col("d:cat", "Category", "dimension"),
        col("d:year", "Year", "dimension", "number"),
        col("m:qty", "Quantity", "measure", "number"),
      ],
      Array.from({ length: n }, (_, i) => [`S${String(i).padStart(3, "0")}`, 2024, i + 1]),
    );
  const draw = (n: number) =>
    render(
      <PrintLayout
        payload={payload(
          def,
          { t: { status: "ok", results: { main: sectionData(n) } } },
          { assets: { [image]: { type: "image/png", data: btoa("x") } } },
        )}
      />,
    ).container;

  test("every tab prints under its name, sections under theirs, content in place", () => {
    const c = within(draw(2));
    expect(c.getByRole("heading", { name: "Cover" })).toBeTruthy();
    expect(c.getByRole("heading", { name: "Detail" })).toBeTruthy();
    expect(c.getByRole("heading", { name: "Category: S000" })).toBeTruthy();
    expect(c.getByRole("heading", { name: "Category: S001" })).toBeTruthy();
    expect(c.getByRole("heading", { name: "Notes" })).toBeTruthy();
    expect(c.getByText("<b>raw</b>")).toBeTruthy();
    expect(c.getByRole("img", { name: "Logo" }).getAttribute("src")).toStartWith("blob:");
    expect(c.queryByRole("columnheader", { name: "Category" })).toBeNull();
  });

  test("text longer than its box grows instead of being cut", () => {
    const long = ReportDefinitionSchema.parse({
      blocks: [
        {
          id: "n",
          type: "text",
          markdown: "word ".repeat(600),
          layout: { x: 0, y: 0, w: 480, h: 160 },
        },
        { id: "s", type: "text", markdown: "Hi", layout: { x: 500, y: 0, w: 480, h: 160 } },
      ],
    });
    const { container } = render(<PrintLayout payload={payload(long, {})} />);
    const flow = container.querySelector("[data-print-flow] [data-block-id=n]");
    expect(flow?.className).not.toContain("overflow-hidden");
    expect(container.querySelector("[data-print-band] [data-block-id=s]")).toBeTruthy();
  });

  test("the first 100 sections print, and the printout says so", () => {
    const container = draw(130);
    const c = within(container);
    expect(c.getAllByRole("heading", { name: /^Category: / })).toHaveLength(100);
    expect(container.textContent).toContain("Showing the first 100 of 130 sections.");
  });
});

describe("Print sections", () => {
  const blocks = (
    list: { id: string; type: string; x: number; y: number; w: number; h: number }[],
  ) =>
    definition(
      list.map(({ id, type, x, y, w, h }) =>
        type === "table"
          ? { id, type, columns: ["d:cat"], layout: { x, y, w, h } }
          : {
              id,
              type,
              chart: "column",
              category: "d:cat",
              measures: ["m:qty"],
              layout: { x, y, w, h },
            },
      ),
    ).blocks;

  test("side-by-side blocks stay in one band, in reading order", () => {
    const list = blocks([
      { id: "right", type: "chart", x: 580, y: 10, w: 540, h: 300 },
      { id: "left", type: "chart", x: 0, y: 0, w: 560, h: 300 },
      { id: "below", type: "table", x: 0, y: 340, w: 1120, h: 200 },
    ]);
    const sections = printSections(list, "free", () => false);
    expect(sections.map((s) => s.kind)).toEqual(["band", "band"]);
    const first = sections[0];
    if (first?.kind !== "band") throw new Error("band expected");
    expect(first.items.map((p) => p.block.id)).toEqual(["left", "right"]);
    expect(first.items.map((p) => p.rect.y)).toEqual([0, 10]);
    expect(first.height).toBe(310);
  });

  test("a table taller than its box flows full width after its band", () => {
    const list = blocks([
      { id: "table", type: "table", x: 0, y: 0, w: 560, h: 300 },
      { id: "chart", type: "chart", x: 580, y: 0, w: 540, h: 300 },
    ]);
    const sections = printSections(list, "free", (b) => b.id === "table");
    expect(
      sections.map((s) => (s.kind === "band" ? s.items.map((p) => p.block.id) : s.block.id)),
    ).toEqual([["chart"], "table"]);
    // 600 rows never fit a 300px box.
    expect(tableHeight(600)).toBeGreaterThan(300);
  });

  test("a band taller than a page stacks its charts and flows its tables", () => {
    const list = blocks([
      { id: "a", type: "chart", x: 0, y: 0, w: 560, h: 900 },
      { id: "b", type: "chart", x: 580, y: 0, w: 540, h: 900 },
      { id: "t", type: "table", x: 0, y: 950, w: 560, h: 900 },
    ]);
    const sections = printSections(list, "free", () => false);
    expect(sections.map((s) => s.kind)).toEqual(["band", "band", "flow"]);
    for (const s of sections) if (s.kind === "band") expect(s.height).toBeLessThanOrEqual(740);
  });

  test("grid layouts are placed in pixels", () => {
    const grid = definition(
      [
        { id: "a", type: "table", columns: ["d:cat"], layout: { x: 0, y: 0, w: 6, h: 4 } },
        { id: "b", type: "table", columns: ["d:cat"], layout: { x: 6, y: 0, w: 6, h: 4 } },
      ],
      "grid",
    );
    const [band] = printSections(grid.blocks as Block[], "grid", () => false);
    if (band?.kind !== "band") throw new Error("band expected");
    expect(band.items[1]?.rect.x).toBeGreaterThan(500);
  });
});

describe("Ready signal", () => {
  test("waits for every chart to finish drawing, then resolves", async () => {
    const root = document.createElement("div");
    root.innerHTML = `<div data-chart-state="drawing"></div><p data-print-pending>Loading chart…</p>`;
    let ready = false;
    const done = waitForPrintReady(root, { timeoutMs: 5000 }).then(() => {
      ready = true;
    });
    await new Promise((r) => setTimeout(r, 80));
    expect(ready).toBe(false);
    expect(pendingParts(root)).toHaveLength(2);
    root.querySelector("p")?.remove();
    (root.firstElementChild as HTMLElement).dataset.chartState = "drawn";
    await done;
    expect(ready).toBe(true);
  });

  test("a chart that never finishes rejects with an Error", async () => {
    const root = document.createElement("div");
    root.innerHTML = `<div data-chart-state="drawing"></div>`;
    await expect(waitForPrintReady(root, { timeoutMs: 50 })).rejects.toThrow(
      "A chart didn’t finish drawing in time",
    );
  });
});

describe("Render-only page", () => {
  test("quackuiRender draws the layout and resolves when ready; a bad payload rejects", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const win = {} as Window;
    installRender(win, container, 5000);
    const render = win.quackuiRender;
    if (!render) throw new Error("not installed");
    const def = definition([tableBlock()]);
    await act(() => render(payload(def, { t: { status: "ok", results: { main: tableRows(3) } } })));
    expect(container.querySelector("[data-print-layout]")).toBeTruthy();
    expect(container.querySelectorAll("table.print-table tbody tr")).toHaveLength(3);
    await expect(render({ title: 1 } as unknown as RenderPayload)).rejects.toThrow(
      "Invalid render payload",
    );
    container.remove();
  });

  test("the render page loads only bundled code: no external URLs", async () => {
    const html = await Bun.file(new URL("../render.html", import.meta.url)).text();
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).toContain('src="/src/render/main.tsx"');
    const main = await Bun.file(new URL("./render/main.tsx", import.meta.url)).text();
    expect(main).toContain("@fontsource-variable/inter");
  });
});

const printRoot = () =>
  ([...document.body.children].find((el) => el.classList.contains("quackui-print-root")) as
    | HTMLElement
    | undefined) ?? null;

describe("Print in the tab", () => {
  test("mounts the layout beside the app, prints it alone and takes it away afterwards", async () => {
    const app = document.createElement("div");
    app.id = "root";
    app.textContent = "Ribbon and panes";
    document.body.append(app);
    let printed: HTMLElement | null = null;
    const def = definition([tableBlock({ pageSize: 25 })]);
    await act(() =>
      printReport(payload(def, { t: { status: "ok", results: { main: tableRows(300) } } }), {
        print: () => {
          printed = printRoot();
        },
        timeoutMs: 5000,
      }),
    );
    const root = printed as HTMLElement | null;
    if (!root) throw new Error("nothing printed");
    // The printed subtree is the layout only: the app is a sibling the print stylesheet hides.
    expect(root.parentElement).toBe(document.body);
    expect(root.contains(app)).toBe(false);
    expect(root.textContent).not.toContain("Ribbon and panes");
    expect(root.querySelectorAll("table.print-table tbody tr")).toHaveLength(300);
    expect(styles).toMatch(
      /body:has\(> \.quackui-print-root\) > :not\(\.quackui-print-root\) \{[^}]*display: none !important;/,
    );
    act(() => {
      window.dispatchEvent(new Event("afterprint"));
    });
    expect(printRoot()).toBeNull();
    app.remove();
  });
});

test("paper puts every colour the dark theme changes back to its light value", () => {
  const tokens = (selector: string) => {
    const body = styles.split(`\n${selector} {`)[1]?.split("\n}")[0] ?? "";
    return new Map([...body.matchAll(/(--color-[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
  };
  const light = tokens("@theme");
  const paper = tokens(".quackui-print-root");
  const dark = [...tokens(".dark").keys()];
  expect(dark).toContain("--color-grid-column");
  expect([...paper.keys()]).toEqual(expect.arrayContaining(dark));
  // The rest of the dark list is Tailwind's own scales, whose light values aren't in this file.
  for (const name of dark.filter((n) => light.has(n))) {
    expect([name, paper.get(name)]).toEqual([name, light.get(name)]);
  }
  expect(light.has("--color-grid-column")).toBe(true);
});

test("a KPI prints as its tile, with value, target and change (kpi-tiles)", () => {
  const def = definition([
    {
      id: "k",
      type: "kpi",
      measure: "m:qty",
      target: { kind: "value", value: 200 },
      comparison: { field: "d:year", period: "this:year", against: "year" },
      layout: { x: 0, y: 0, w: 280, h: 160 },
    },
  ]);
  const value = (n: number) => resultOf([col("m:qty", "Quantity", "measure", "number")], [[n]]);
  const { container } = render(
    <PrintLayout
      payload={payload(def, {
        k: { status: "ok", results: { main: value(110), comparison: value(100) } },
      })}
    />,
  );
  expect(container.querySelector("[data-kpi-value]")?.textContent).toBe("110");
  expect(container.querySelector("[data-kpi-target]")?.textContent).toContain("55.0% of target");
  expect(container.querySelector("[data-kpi-change]")?.textContent).toContain("+10 (+10.0%)");
});

test("a shared or embedded chart names its folded rows Other, never (empty)", async () => {
  const { payloadOf } = await import("./pages/SharePage");
  const def = definition([
    {
      id: "c",
      type: "chart",
      chart: "column",
      title: "By category",
      category: "d:cat",
      measures: ["m:qty"],
      layout: { x: 0, y: 0, w: 600, h: 300 },
    },
  ]);
  const main: QueryResult = {
    ...resultOf(
      [col("d:cat", "Category", "dimension"), col("m:qty", "Quantity", "measure", "number")],
      [
        ["Toys", 5],
        [null, 9],
      ],
    ),
    folds: [{ field: "d:cat", rows: [{ row: 1, values: 4 }] }],
  };
  const view = {
    ...payload(def, { c: { status: "ok", results: { main } } }),
    rowScope: "unrestricted",
    columnsMasked: false,
  };
  const { container } = render(<PrintLayout payload={payloadOf(view as never)} />);
  const heads = [...container.querySelectorAll("th[scope='row']")].map((th) => th.textContent);
  expect(heads).toEqual(["Toys", "Other (4 categories)"]);
  expect(container.textContent).toContain("Other combines 4 more categories.");
  expect(container.textContent).not.toContain("(empty)");
});
