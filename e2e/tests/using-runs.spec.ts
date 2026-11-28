import { expect, type Page, test } from "@playwright/test";
import { command, docTab, EDITOR, openFile, openRow, shot, signIn, VIEWER } from "./helpers";

// Runs after using-reports.spec.ts: the "Sales overview" report (with a required Year prompt)
// exists, and so do the viewer and editor accounts.
test.describe.configure({ mode: "serial" });

async function openReport(page: Page) {
  await openFile(page, "Reports");
  await openRow(page, "Reports", "Sales overview");
  await expect(page).toHaveURL(/\/reports\/[0-9a-f-]+$/);
}

async function retailModelId(page: Page): Promise<string> {
  const { models } = await (await page.request.get("/api/models")).json();
  const model = models.find((model: { name: string }) => model.name === "Retail");
  if (!model?.id) throw new Error("Retail fixture model is unavailable");
  return model.id;
}

test("Run now opens a live run tab next to the report", async ({ page }) => {
  await signIn(page, VIEWER.email, VIEWER.password);
  await openReport(page);
  await page.getByLabel("Year values").fill("2024");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/p\./);
  await command(page, "Home", "Run now");

  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+$/);
  await expect(docTab(page)).toHaveCount(2);
  await expect(docTab(page).and(page.getByRole("tab", { selected: true }))).toContainText(/Run/);
  await expect(page.getByText("Succeeded").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel("Prompt answers")).toContainText("2024");
  const results = page.getByRole("region", { name: "Results" });
  await expect(results.getByRole("columnheader", { name: "Total" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Run log" })).toContainText("Queued");
  const sqlDock = page.getByRole("region", { name: "SQL", exact: true });
  await expect(sqlDock).toBeVisible();
  const viewport = page.viewportSize();
  expect((await sqlDock.boundingBox())?.width).toBeLessThanOrEqual((viewport?.width ?? 0) / 4);
  await shot(page, "11-run-doc");

  // Back on the report, its History pane lists the run.
  await docTab(page, /^Sales overview/).click();
  await command(page, "Home", "History");
  await expect(page.getByRole("button", { name: /^Open run queued/ }).first()).toBeVisible();

  // File › Runs lists it too.
  await openFile(page, "Runs");
  await expect(
    page
      .getByRole("table", { name: "Runs" })
      .getByRole("row", { name: /Sales overview/ })
      .first(),
  ).toBeVisible();
});

test("an editor adds a daily schedule from the Schedules pane", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await openReport(page);
  await command(page, "Home", "Schedules");
  await page.getByRole("button", { name: /Add schedule/ }).click();

  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Morning");
  await dialog.getByLabel("Runs", { exact: true }).selectOption("daily");
  await dialog.getByLabel("At", { exact: true }).fill("07:00");
  await dialog.getByLabel("Time zone").selectOption("Europe/London");
  await expect(dialog.getByRole("region", { name: "Next runs" }).getByRole("listitem")).toHaveCount(
    3,
  );
  await dialog.getByLabel("Year values").fill("2024");
  await shot(page, "12-schedule-dialog");
  await dialog.getByRole("button", { name: "Add schedule" }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByText("Every day at 07:00")).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit Morning" })).toBeVisible();
});

test("a viewer sees schedules read-only", async ({ page }) => {
  await signIn(page, VIEWER.email, VIEWER.password);
  await openReport(page);
  await command(page, "Home", "Schedules");
  await expect(page.getByText("Every day at 07:00")).toBeVisible();
  await expect(page.getByRole("button", { name: /Add schedule/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit Morning" })).toHaveCount(0);
});

test("a free-form report fits the window and can show at actual size", async ({ page }) => {
  await signIn(page, VIEWER.email, VIEWER.password);
  await openReport(page);
  await page.getByLabel("Year values").fill("2024");
  await page.getByRole("button", { name: "Apply" }).click();
  const free = page.locator("[data-layout=free]:visible");
  const scaleOf = async () => Number(await free.getAttribute("data-scale"));

  await page.setViewportSize({ width: 1920, height: 1000 });
  await expect.poll(scaleOf).toBe(1);
  await page.setViewportSize({ width: 900, height: 900 });
  await expect.poll(scaleOf).toBeLessThan(1);
  await page.getByRole("button", { name: "Actual size" }).click();
  await expect.poll(scaleOf).toBe(1);
});

test("a saved v1 map run reopens with its original data, geometry, and style", async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  const headers = { origin: new URL(page.url()).origin };
  const modelId = await retailModelId(page);

  const category = "d:retail.main.dim_product.category";
  const qty = "m:retail.main.sales.quantity.sum";
  const amount = "m:retail.main.sales.net_amount.sum";
  const width = 560;
  const chart = (region: string, measure: string, color: string, w: number) => ({
    id: "map",
    type: "chart",
    chart: "map",
    title: "Regional sales",
    layout: { x: 16, y: 24, w, h: 320 },
    bindings: {
      region: [{ id: "region", field: category }],
      values: [{ id: "value", field: measure }],
    },
    chartConfig: {
      version: 1,
      templateRevision: 1,
      preset: region === "Toys" ? "orchid" : "terracotta",
      renderer: "svg",
      overrides: { visualMap: [{ id: "intensity", inRange: { color: [color, color] } }] },
      asset: {
        kind: "inline",
        revision: 1,
        featureKey: "key",
        geometry: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              properties: { key: region },
              geometry: {
                type: "Polygon",
                coordinates:
                  region === "Toys"
                    ? [
                        [
                          [1, 1],
                          [2, 1],
                          [2, 2],
                          [1, 1],
                        ],
                      ]
                    : [
                        [
                          [1, 1],
                          [2, 1],
                          [2, 2],
                          [1, 2],
                          [1, 1],
                        ],
                      ],
              },
            },
          ],
        },
      },
    },
  });
  const historyColor = "#243674";
  const create = await page.request.post("/api/reports", {
    headers,
    data: {
      modelId,
      name: "Map revision history",
      chartWriteVersion: 1,
      definition: { blocks: [chart("Toys", qty, historyColor, width)] },
    },
  });
  expect(await create.json(), `create status ${create.status()}`).toMatchObject({
    report: { name: "Map revision history" },
  });
  const { report } = await create.json();
  const start = await page.request.post(`/api/reports/${report.id}/runs`, {
    headers,
    data: { answers: {} },
  });
  expect(start.status()).toBe(202);
  const { run } = await start.json();
  await page.goto(`/runs/${run.id}`);
  await expect(page.getByText("Succeeded").first()).toBeVisible({ timeout: 30_000 });
  const block = page.getByRole("region", { name: "Regional sales" });
  const svg = block.locator("[data-chart-renderer=svg] svg");
  await expect(svg).toBeVisible();
  const retainedMark = () =>
    svg.locator("path[fill]").evaluateAll((paths, expected) => {
      const mark = paths.find((path) => {
        const fill = path.getAttribute("fill");
        return fill === expected || /^rgba?\(\s*36,\s*54,\s*116(?:,\s*1)?\)$/.test(fill ?? "");
      });
      return mark?.getAttribute("d");
    }, historyColor);
  await expect.poll(retainedMark).toBeTruthy();
  const geometry = await retainedMark();

  const update = await page.request.put(`/api/reports/${report.id}`, {
    headers,
    data: {
      name: report.name,
      revision: report.revision,
      chartWriteVersion: 1,
      definition: { blocks: [chart("Home", amount, "#7c2d12", 640)] },
    },
  });
  expect(update.status()).toBe(200);
  expect(await update.json()).toMatchObject({
    report: { definition: { blocks: [{ chartConfig: { preset: "terracotta" } }] } },
  });
  const snapshot = await page.request.get(`/api/runs/${run.id}`);
  expect(await snapshot.json()).toMatchObject({
    run: { definition: { blocks: [{ chartConfig: { preset: "orchid" } }] } },
  });

  const queries: string[] = [];
  page.on("request", (request) => {
    if (/\/api\/models\/[^/]+\/query(?:\/|$)/.test(new URL(request.url()).pathname)) {
      queries.push(request.url());
    }
  });
  await page.reload();
  await expect.poll(retainedMark).toBe(geometry);
  await expect(page.locator("[data-block-id=map]")).toHaveCSS("width", `${width}px`);
  await block.getByRole("button", { name: "Show chart data" }).click();
  const table = block.getByRole("table");
  await expect(table.getByRole("columnheader", { name: "Quantity" })).toBeVisible();
  await expect(table.getByRole("cell", { name: "Toys", exact: true })).toBeVisible();
  await expect(table.getByRole("cell", { name: "Home", exact: true })).toHaveCount(0);
  expect(queries).toEqual([]);
});

test("ordinary and prepared candles bind once, save and survive reopening history", async ({
  page,
}) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  const headers = { origin: new URL(page.url()).origin };
  const modelId = await retailModelId(page);
  const date = (column: string) => `d:retail.main.dim_date.${column}`;
  const role = (id: string, field: string) => [{ id, field }];
  const config = { version: 1, templateRevision: 1, preset: "legacy", renderer: "svg" };
  const category = {
    id: "ordinary",
    type: "chart",
    chart: "column",
    title: "Daily quantity",
    category: date("full_date"),
    measures: ["m:retail.main.sales.quantity.sum"],
    chartConfig: config,
    layout: { x: 16, y: 24, w: 520, h: 280 },
  };
  const candle = {
    id: "candles",
    type: "chart",
    chart: "candlestick",
    title: "Prepared readings",
    chartConfig: config,
    layout: { x: 560, y: 24, w: 520, h: 280 },
    bindings: {
      category: role("date", date("full_date")),
      observation: role("observation", date("full_date")),
      open: role("open", date("day_of_week")),
      close: role("close", date("month")),
      low: role("low", date("quarter")),
      high: role("high", date("day_of_month")),
    },
  };
  const filters = [
    {
      id: "period",
      field: date("full_date"),
      op: "between",
      values: ["2024-01-08", "2024-01-10"],
    },
  ];
  const read = (block: typeof candle) => ({ filters, blocks: [category, block] });
  const create = await page.request.post("/api/reports", {
    headers,
    data: {
      modelId,
      name: "Prepared chart history",
      chartWriteVersion: 1,
      definition: read(candle),
    },
  });
  const saved = await create.json();
  expect({ status: create.status(), error: saved.error }).toEqual({
    status: 201,
    error: undefined,
  });
  const reportPath = `/reports/${saved.report.id}`;
  const reportUrl = `/api${reportPath}`;
  await page.goto(reportPath);
  const ordinary = page.getByRole("figure", { name: "Daily quantity" });
  const prepared = page.getByRole("figure", { name: "Prepared readings" });
  const svg = (figure: typeof prepared) => figure.locator("[data-chart-renderer=svg] svg");
  await expect(svg(ordinary)).toBeVisible();
  await expect(svg(prepared)).toBeVisible();
  await prepared.getByRole("button", { name: "Show chart data" }).click();
  // The filter leaves precisely three observations in the saved rendering.
  await expect(prepared.getByRole("row")).toHaveCount(4);

  await page.goto(`${reportPath}/edit`);
  const slot = page.locator("[data-block-id=candles]");
  await svg(prepared).click();
  const openRole = slot.getByRole("button", { name: "Open", exact: true });
  await expect(openRole).toBeVisible();
  await openRole.press("Enter");
  await expect(openRole).toHaveAttribute("aria-pressed", "true");

  const start = await page.request.post(`${reportUrl}/runs`, { headers, data: { answers: {} } });
  expect(start.status()).toBe(202);
  const { run } = await start.json();
  await page.goto(`/runs/${run.id}`);
  await expect(page.getByText("Succeeded").first()).toBeVisible({ timeout: 30_000 });
  const detail = await (await page.request.get(`/api/runs/${run.id}`)).json();
  expect(
    detail.run.queries.map((query: { blockId: string; part: string; params: unknown }) => [
      query.blockId,
      query.part,
      query.params,
    ]),
  ).toEqual([
    ["ordinary", "main", ["2024-01-08", "2024-01-10"]],
    ["candles", "main", ["2024-01-08", "2024-01-10"]],
  ]);
  await expect(svg(ordinary)).toBeVisible();
  await expect(svg(prepared)).toBeVisible();

  const save = (revision: number, blocks: object[]) =>
    page.request.put(reportUrl, {
      headers,
      data: {
        name: saved.report.name,
        revision,
        chartWriteVersion: 1,
        definition: { filters, blocks },
      },
    });
  const constrained = {
    ...category,
    chartConfig: {
      ...config,
      overrides: { yAxis: [{ id: "value-axis", interval: 0.000001 }] },
    },
  };
  const constraintSave = await save(saved.report.revision, [constrained, candle]);
  expect(constraintSave.status()).toBe(200);
  const constrainedReport = (await constraintSave.json()).report;
  await page.goto(reportPath);
  await expect(
    ordinary.getByRole("alert").filter({ hasText: "Chart could not be drawn" }),
  ).toBeVisible();
  await expect(svg(prepared)).toBeVisible();

  const ambiguous = {
    ...candle,
    bindings: { ...candle.bindings, category: role("date", date("month")) },
    layout: { ...candle.layout, w: 560, x: 544 },
  };
  const update = await save(constrainedReport.revision, [category, ambiguous]);
  expect(update.status()).toBe(200);
  await page.goto(reportPath);
  await expect(
    prepared.getByText("1 categories have multiple observations and were omitted."),
  ).toBeVisible();
  await expect(svg(prepared)).toHaveCount(0);
  await expect(svg(ordinary)).toBeVisible();

  const requests: string[] = [];
  page.on("request", (request) => {
    if (/\/api\/models\/[^/]+\/query(?:\/|$)/.test(new URL(request.url()).pathname)) {
      requests.push(request.url());
    }
  });
  const reopened = await page.evaluate(
    (runId) =>
      Reflect.get(globalThis, "quack").invoke("workspace.open", { kind: "run", ref: runId }),
    run.id,
  );
  expect(reopened).toMatchObject({ ok: true });
  await expect(svg(prepared)).toBeVisible();
  await expect(page.locator("[data-block-id=candles]:visible")).toHaveCSS("width", "520px");
  await prepared.getByRole("button", { name: "Show chart data" }).click();
  await expect(prepared.getByRole("row")).toHaveCount(4);
  expect(requests).toEqual([]);
});

test("a disappearing split series keeps its palette slot through a real refresh", async ({
  page,
}) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  const headers = { origin: new URL(page.url()).origin };
  const modelId = await retailModelId(page);
  const create = await page.request.post("/api/reports", {
    headers,
    data: {
      modelId,
      name: "Chart refresh slots",
      chartWriteVersion: 1,
      definition: {
        filters: [
          {
            id: "category",
            field: "d:retail.main.dim_product.category",
            op: "in",
            values: ["Apparel", "Toys"],
            prompt: { label: "Category", required: true },
          },
        ],
        blocks: [
          {
            id: "split",
            type: "chart",
            chart: "column",
            title: "Quantity by category",
            category: "d:retail.main.dim_date.year",
            series: "d:retail.main.dim_product.category",
            measures: ["m:retail.main.sales.quantity.sum"],
            chartConfig: { version: 1, templateRevision: 1, preset: "harbour", renderer: "svg" },
            layout: { x: 16, y: 24, w: 600, h: 320 },
          },
        ],
      },
    },
  });
  expect(create.status()).toBe(201);
  const { report } = await create.json();
  await page.goto(`/reports/${report.id}`);
  const chart = page.getByRole("figure", { name: "Quantity by category" });
  const svg = chart.locator("[data-chart-renderer=svg] svg");
  await expect(svg).toBeVisible();
  const data = chart.getByRole("table");
  const marks = () =>
    svg
      .locator("path[fill]")
      .evaluateAll((paths) => paths.map((path) => path.getAttribute("fill")?.toLowerCase()));
  await expect(data.getByRole("columnheader", { name: "Apparel" })).toBeVisible();
  await expect(data.getByRole("columnheader", { name: "Toys" })).toBeVisible();
  await expect.poll(marks).toEqual(expect.arrayContaining(["#2563eb", "#0f766e"]));
  const answer = async (category: string[]) => {
    const outcome = await page.evaluate(
      ({ docId, category }) =>
        Reflect.get(globalThis, "quack").invoke("reports.setAnswers", {
          docId,
          answers: { category },
        }),
      { docId: `report:${report.id}`, category },
    );
    expect(outcome).toMatchObject({ ok: true });
  };

  await answer(["Toys"]);
  await expect(data.getByRole("columnheader", { name: "Apparel" })).toHaveCount(0);
  await expect.poll(marks).toContain("#0f766e");
  await expect.poll(marks).not.toContain("#2563eb");
  const refreshed = page.waitForResponse((response) => response.url().endsWith("/query/batch"));
  await command(page, "Home", "Refresh Data");
  const batch = await refreshed;
  expect(batch.ok()).toBeTruthy();
  const body = await batch.json();
  expect(body.outcomes).toHaveLength(1);
  expect(body.outcomes[0].result.cached).toBe(false);
  await expect(page.getByText(/^Last refresh /)).toBeVisible();
  await expect.poll(marks).toContain("#0f766e");

  await answer(["Apparel", "Toys"]);
  await expect(page.getByText("Current view not refreshed")).toBeVisible();
  await expect(data.getByRole("columnheader", { name: "Apparel" })).toBeVisible();
  await expect.poll(marks).toEqual(expect.arrayContaining(["#2563eb", "#0f766e"]));
});
