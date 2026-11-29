import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { ADMIN, ADMIN_NEW_PASSWORD, VIEWER } from "./helpers";

test("page JavaScript can discover and invoke browser commands", async ({ page }) => {
  await page.goto("/login");
  const result = await page.evaluate(async () => {
    const quack = Reflect.get(globalThis, "quack");
    return {
      geometry: quack.help("blocks.setGeometry"),
      help: quack.help(),
      unknown: await quack.invoke("example.unknown"),
    };
  });
  expect(result.geometry).toMatchObject({
    resultSchema: { type: "object", required: ["x", "y", "w", "h"] },
    notes: expect.arrayContaining([
      expect.stringContaining("1120px"),
      expect.stringContaining("12 columns"),
    ]),
    relatedCommands: expect.arrayContaining(["reports.inspectDraft"]),
  });
  expect(result.help).toMatchObject({ version: 1, commands: expect.any(Array) });
  expect(result.unknown).toMatchObject({ ok: false, error: { code: "unknown_command" } });
});

async function invoke<T>(page: Page, id: string, input?: unknown): Promise<T> {
  const result = await page.evaluate(
    ({ id, input }) => Reflect.get(globalThis, "quack").invoke(id, input),
    { id, input },
  );
  expect(result, `${id} ${JSON.stringify(result.error ?? "")}`).toMatchObject({ ok: true });
  return result.value as T;
}

test("browser commands build a report in the shared tab, run it and schedule it", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  const signIn = await page.evaluate(
    async ({ email, passwords }) => {
      const quack = Reflect.get(globalThis, "quack");
      for (const password of passwords) {
        const result = await quack.invoke("auth.signIn", { email, password });
        // A fresh stack (this file run alone) still has the default password to change.
        if (result.ok && result.value.mustChangePassword)
          return quack.invoke("auth.changePassword", {
            currentPassword: password,
            newPassword: passwords[0],
          });
        if (result.ok) return result;
      }
      return { ok: false };
    },
    { email: ADMIN.email, passwords: [ADMIN_NEW_PASSWORD, ADMIN.password] },
  );
  expect(signIn).toMatchObject({ ok: true, value: { role: "admin" } });
  await expect(page.getByRole("button", { name: /^Search reports/ })).toBeVisible();

  const failedLoad = await page.evaluate(() =>
    Reflect.get(globalThis, "quack").invoke("workspace.open", {
      kind: "report",
      ref: "00000000-0000-4000-8000-000000000999",
      mode: "edit",
    }),
  );
  expect(failedLoad).toMatchObject({ ok: false, error: { code: "document_load_failed" } });

  type Source = { id: string; name: string; status: string };
  let sourceId = "";
  await expect
    .poll(
      async () => {
        const { sources } = await invoke<{ sources: Source[] }>(page, "sources.list");
        sourceId =
          sources.find((source) => source.name === "retail.duckdb" && source.status === "ready")
            ?.id ?? "";
        return sourceId;
      },
      { timeout: 60_000 },
    )
    .not.toBe("");
  expect(await invoke(page, "sources.inspect", { sourceId })).toMatchObject({
    catalog: { tables: expect.any(Array) },
  });
  const uploaded = await page.evaluate(async (data) => {
    const file = new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], "commands.duckdb");
    return Reflect.get(globalThis, "quack").invoke("sources.upload", { file });
  }, readFileSync("../.e2e-data/samples/web_analytics.duckdb").toString("base64"));
  expect(uploaded).toMatchObject({ ok: true, value: { name: "commands.duckdb" } });

  const draft = await invoke<{ docId: string }>(page, "models.draft", {
    name: "Command API model",
    sources: [{ sourceId, alias: "retail" }],
  });
  await expect(page).toHaveURL(/\/models\/new\//);
  type Item = { id: string; inference?: { confidence: string; reviewed: boolean } };
  const {
    draft: { definition },
  } = await invoke<{ draft: { definition: Record<string, Item[]> } }>(page, "models.inspectDraft", {
    docId: draft.docId,
  });
  for (const [kind, items] of Object.entries(definition)) {
    for (const item of items) {
      if (item.inference?.confidence === "unsure" && !item.inference.reviewed) {
        await invoke(page, "models.acceptItem", { docId: draft.docId, kind, itemId: item.id });
      }
    }
  }
  await expect(page.getByRole("button", { name: "Save model" }).first()).toBeEnabled();
  await invoke(page, "workspace.selectTool", { toolKey: "modelDraft:right:model" });
  const modelName = page.getByRole("textbox", { name: "Name", exact: true });
  await expect(modelName).toBeVisible();
  await modelName.fill("Command API model edited by user");
  await invoke(page, "models.setMetadata", { docId: draft.docId, description: "Edited by agent" });
  expect(await invoke(page, "models.inspectDraft", { docId: draft.docId })).toMatchObject({
    draft: { name: "Command API model edited by user", description: "Edited by agent" },
  });
  const { model } = await invoke<{ model: { id: string; currentVersion: number } }>(
    page,
    "models.save",
    { docId: draft.docId },
  );
  expect(model.currentVersion).toBe(1);
  expect(await invoke(page, "models.versions", { modelId: model.id })).toMatchObject([
    { version: 1 },
  ]);

  // Await creation and issue an editor command immediately in the same browser task.
  const created = await page.evaluate(async (modelId) => {
    const quack = Reflect.get(globalThis, "quack");
    const created = await quack.invoke("reports.create", { name: "Command API report", modelId });
    if (!created.ok) return created;
    const fields = await quack.invoke("reports.fields", { docId: created.value.document.docId });
    return { created, fields };
  }, model.id);
  expect(created).toMatchObject({ created: { ok: true }, fields: { ok: true } });
  const { report, document } = created.created.value as {
    report: { id: string };
    document: { docId: string };
  };
  const fields = created.fields.value as { id: string; role: string }[];
  const docId = document.docId;
  await page.getByRole("textbox", { name: "Report name" }).fill("Report edited by user");
  const fieldIds = [
    fields.find((field) => field.id === "d:retail.main.dim_product.category")?.id,
    fields.find((field) => field.id === "m:retail.main.sales.quantity.sum")?.id,
  ].filter(Boolean);
  expect(fieldIds).toHaveLength(2);
  const before = await invoke(page, "reports.inspectDraft", { docId });
  const rejected = await page.evaluate(
    (docId) =>
      Reflect.get(globalThis, "quack").invoke("reports.applyEdits", {
        docId,
        edits: [
          { type: "setMetadata", name: "Rejected name" },
          {
            type: "addBlock",
            block: { type: "chart", chart: "line", category: "unknown", measures: ["unknown"] },
          },
        ],
      }),
    docId,
  );
  expect(rejected).toMatchObject({
    ok: false,
    error: { code: "invalid_report", details: { problems: expect.any(Array) } },
  });
  expect(await invoke(page, "reports.inspectDraft", { docId })).toEqual(before);

  const edits = [
    { type: "setMetadata", description: "Grouped edit" },
    {
      type: "addBlock",
      block: {
        type: "table",
        title: "Category scorecard",
        columns: fieldIds,
        layout: { x: 0, y: 0, w: 560, h: 120 },
      },
    },
  ];
  await invoke(page, "reports.applyEdits", { docId, edits });
  await page
    .getByRole("toolbar", { name: "Quick access" })
    .getByRole("button", { name: "Undo" })
    .click();
  expect(await invoke(page, "reports.inspectDraft", { docId })).toEqual(before);
  const {
    addedBlockIds: [blockId],
  } = await invoke<{ addedBlockIds: string[] }>(page, "reports.applyEdits", { docId, edits });
  expect(blockId).toBeTruthy();
  expect(await invoke(page, "reports.results", { docId, blockId })).toMatchObject({
    state: "ready",
  });
  await invoke(page, "reports.save", { docId });
  await invoke(page, "workspace.setMode", { docId, mode: "read" });
  await expect
    .poll(() => invoke(page, "reports.inspectRendering", { docId, blockId }))
    .toMatchObject({
      state: "ready",
      renderedRows: 7,
      overflow: { vertical: true },
    });
  const resize = await page.evaluate(
    async ({ docId, blockId }) => {
      const quack = Reflect.get(globalThis, "quack");
      const mode = await quack.invoke("workspace.setMode", { docId, mode: "edit" });
      if (!mode.ok) return mode;
      return quack.invoke("blocks.setGeometry", {
        docId,
        blockId,
        geometry: { x: 0, y: 0, w: 560, h: 400 },
      });
    },
    { docId, blockId },
  );
  expect(resize).toMatchObject({ ok: true });
  const saved = await invoke<{ revision: number }>(page, "reports.save", { docId });
  await invoke(page, "workspace.setMode", { docId, mode: "read" });
  await expect
    .poll(() => invoke(page, "reports.inspectRendering", { docId, blockId }))
    .toMatchObject({
      state: "ready",
      renderedRows: 7,
      fullyVisibleRows: 7,
      overflow: { vertical: false },
    });

  await invoke(page, "schedules.preview", { cron: "0 7 * * *", timezone: "UTC" });
  const schedule = await invoke<{ id: string }>(page, "schedules.create", {
    reportId: report.id,
    schedule: { name: "Command morning", cron: "0 7 * * *", timezone: "UTC" },
  });
  await invoke(page, "workspace.open", { kind: "report", ref: report.id, mode: "read" });
  await invoke(page, "workspace.selectTool", { toolKey: "report:bottom:schedules" });
  await expect(page.getByText("Command morning", { exact: true })).toBeVisible();
  expect(
    await invoke(page, "schedules.setEnabled", {
      reportId: report.id,
      scheduleId: schedule.id,
      enabled: false,
    }),
  ).toMatchObject({ enabled: false });

  expect(
    await invoke(page, "schedules.update", {
      reportId: report.id,
      scheduleId: schedule.id,
      schedule: { name: "Command afternoon", cron: "0 12 * * *", timezone: "UTC" },
    }),
  ).toMatchObject({ name: "Command afternoon", enabled: true });
  await expect(page.getByText("Command afternoon", { exact: true })).toBeVisible();
  const { run } = await invoke<{ run: { id: string } }>(page, "runs.start", {
    reportId: report.id,
  });
  await expect
    .poll(
      async () =>
        (await invoke<{ status: string }>(page, "runs.inspect", { runId: run.id })).status,
    )
    .toBe("succeeded");
  expect(await invoke<unknown[]>(page, "runs.results", { runId: run.id })).not.toHaveLength(0);
  expect(await invoke(page, "runs.inspect", { runId: run.id })).toMatchObject({
    reportRevision: saved.revision,
  });

  await invoke(page, "workspace.openFile", { page: "reports" });
  await expect(page.getByRole("heading", { name: "Reports", exact: true })).toBeVisible();
  await invoke(page, "workspace.filterList", { query: "Report edited by user" });
  await expect(
    page
      .getByRole("table", { name: "Reports" })
      .getByRole("row", { name: /Report edited by user/ }),
  ).toBeVisible();
  expect(await invoke(page, "workspace.listState")).toMatchObject({ ids: [report.id] });

  await invoke(page, "workspace.open", { kind: "report", ref: report.id, mode: "edit" });
  await expect(page.getByRole("textbox", { name: "Report name" })).toBeVisible();
  await invoke(page, "reports.setMetadata", { docId, name: "Unsaved" });
  const closing = await invoke<{ operationId: string }>(page, "workspace.close", { docId });
  const deletion = await invoke<{ operationId: string }>(page, "schedules.delete", {
    reportId: report.id,
    scheduleId: schedule.id,
  });
  const first = await invoke<{ decision: { id: string } }>(page, "operations.inspect", {
    operationId: closing.operationId,
  });
  expect(
    await invoke(page, "operations.inspect", { operationId: deletion.operationId }),
  ).toMatchObject({ canAnswer: false });
  await invoke(page, "decisions.answer", { decisionId: first.decision.id, choice: "cancel" });
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect
    .poll(() => invoke(page, "operations.inspect", { operationId: deletion.operationId }))
    .toMatchObject({
      state: "succeeded",
      value: { deleted: true },
    });
  expect(await invoke(page, "reports.inspectDraft", { docId })).toMatchObject({
    name: "Unsaved",
    dirty: true,
  });
});

test("viewer cannot invoke admin or report mutations", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  const { ok } = await page.evaluate(
    (credentials) => Reflect.get(globalThis, "quack").invoke("auth.signIn", credentials),
    { email: VIEWER.email, password: VIEWER.password },
  );
  test.skip(!ok, "Viewer account is created by app.spec.ts in the full suite.");
  for (const id of ["users.create", "reports.create", "sources.scan", "schedules.create"]) {
    const result = await page.evaluate((id) => Reflect.get(globalThis, "quack").invoke(id), id);
    expect(result).toMatchObject({ ok: false, error: { code: "forbidden" } });
  }
  await invoke(page, "auth.signOut");
  await expect(page.getByRole("heading", { name: "Sign in to QuackUI" })).toBeVisible();
  expect(await invoke(page, "auth.inspect")).toBeNull();
});
