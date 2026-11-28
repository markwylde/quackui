import { afterEach, describe, expect, test } from "bun:test";
import {
  type AlertResult,
  type Delivery,
  type Destination,
  type ModelDefinition,
  ReportDefinitionSchema,
  type RunDetail,
  type Schedule,
  type User,
} from "@quackui/shared";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const MODEL = uuid(101);
const REPORT = uuid(102);
const RUN = uuid(103);
const SCHEDULE = uuid(104);
const MAIL = uuid(111);
const CHAT = uuid(112);
const HOOK = uuid(113);
const at = "2026-01-01T00:00:00.000Z";
const editor: User = { ...admin, id: uuid(3), role: "editor", displayName: "Ed" };

const ref = { alias: "s", schema: "main", table: "f" };
const model: ModelDefinition = {
  tables: [{ id: "t:f", ref, role: "fact", label: "Sales" }],
  dimensions: [{ id: "d:cat", label: "Category", table: ref, column: "cat", kind: "text" }],
  measures: [
    {
      id: "m:qty",
      label: "Quantity",
      table: ref,
      column: "qty",
      aggregation: "sum",
      additivity: { kind: "additive" },
    },
  ],
  joins: [],
  hierarchies: [],
};
const definition = ReportDefinitionSchema.parse({
  filters: [],
  blocks: [
    { id: "t", type: "table", title: "By category", columns: ["d:cat", "m:qty"] },
    { id: "u", type: "table", title: "Names", columns: ["d:cat"] },
  ],
});
const report = {
  id: REPORT,
  name: "Sales overview",
  description: null,
  model: { id: MODEL, name: "Retail" },
  folder: { id: uuid(120), name: "Shared" },
  permission: "edit" as const,
  blockCount: 2,
  revision: 3,
  createdBy: null,
  createdAt: at,
  updatedBy: null,
  updatedAt: at,
  definition,
  modelVersion: 1,
};
const modelDetail = {
  model: {
    id: MODEL,
    name: "Retail",
    description: null,
    currentVersion: 1,
    status: "ok",
    sources: [],
    updatedAt: at,
    createdAt: at,
  },
  version: { version: 1, definition: model, sources: [], createdBy: null, createdAt: at },
  changes: [],
  problems: [],
};
const destinations: Destination[] = [
  {
    id: MAIL,
    type: "email",
    name: "Company mail",
    enabled: true,
    email: {
      host: "smtp.corp.example",
      port: 465,
      tls: "implicit",
      username: "bot",
      from: "bi@corp.example",
      fromName: "",
      allowedDomains: ["corp.example"],
    },
    secrets: { password: true },
    scheduleCount: 2,
    createdAt: at,
    updatedAt: at,
  },
  {
    id: CHAT,
    type: "slack",
    name: "Team chat",
    enabled: true,
    secrets: { token: true },
    scheduleCount: 0,
    createdAt: at,
    updatedAt: at,
  },
  {
    id: HOOK,
    type: "webhook",
    name: "Ops hook",
    enabled: false,
    host: "hooks.example",
    secrets: { address: true, signingSecret: true },
    scheduleCount: 0,
    createdAt: at,
    updatedAt: at,
  },
];
const summaries = destinations.map(({ id, type, name, enabled }) => ({ id, type, name, enabled }));
const list = { body: { destinations, missingSettings: [] } };
const names = { body: { destinations: summaries, missingSettings: [] } };

const schedule = (over: Partial<Schedule> = {}): Schedule => ({
  id: SCHEDULE,
  reportId: REPORT,
  name: "Morning",
  cron: "0 7 * * *",
  timezone: "UTC",
  answers: {},
  enabled: true,
  next: [],
  lastRun: null,
  createdBy: null,
  owner: { id: editor.id, displayName: "Ed" },
  ownerCanRun: true,
  deliveries: [],
  alert: null,
  alertText: null,
  alertProblem: null,
  lastAlert: null,
  restricted: false,
  createdAt: at,
  updatedAt: at,
  ...over,
});
const alertResult: AlertResult = {
  alert: { blockId: "t", measure: "m:qty", op: "gt", values: [5], mode: "on_change" },
  condition: "By category: Quantity greater than 5",
  outcome: "true",
  reason: null,
  matchCount: 12,
  matches: [{ labels: [{ label: "Category", value: "Toys" }], value: "7" }],
};
const run = (over: Partial<RunDetail> = {}): RunDetail => ({
  id: RUN,
  report: { id: REPORT, name: "Sales overview" },
  trigger: "schedule",
  requestedBy: null,
  schedule: { id: SCHEDULE, name: "Morning" },
  scheduledFor: null,
  status: "succeeded",
  errorCode: null,
  error: null,
  cancelRequested: false,
  queuedAt: at,
  startedAt: at,
  finishedAt: at,
  durationMs: 1234,
  canCancel: true,
  answers: {},
  definition,
  labels: { fields: { "d:cat": "Category", "m:qty": "Quantity" }, prompts: {} },
  reportRevision: 3,
  modelId: MODEL,
  modelVersion: 1,
  periodZone: null,
  asOf: null,
  resolvedPeriods: null,
  alert: null,
  canSend: true,
  restricted: false,
  queries: [],
  logs: [],
  ...over,
});
const delivery = (over: Partial<Delivery> = {}): Delivery => ({
  id: uuid(201),
  trigger: "schedule",
  destination: { id: MAIL, name: "Company mail", type: "email" },
  target: "ann@corp.example",
  schedule: "Morning",
  sender: null,
  status: "delivered",
  reason: null,
  mode: "data",
  modeReason: null,
  omitted: [],
  attempts: [{ at, outcome: "delivered", error: null }],
  nextAttemptAt: null,
  createdAt: at,
  finishedAt: at,
  ...over,
});

function api(user: User, extra: Record<string, unknown> = {}) {
  return mockApi({
    "GET /api/auth/me": { body: { user } },
    "GET /api/health": healthReady,
    "GET /api/reports": { body: { reports: [report] } },
    [`GET /api/reports/${REPORT}`]: { body: { report } },
    [`GET /api/models/${MODEL}`]: { body: modelDetail },
    "GET /api/runs": { body: { runs: [], next: null } },
    [`GET /api/runs/${RUN}`]: { body: { run: run() } },
    [`GET /api/runs/${RUN}/results`]: { body: { results: [] } },
    [`GET /api/runs/${RUN}/deliveries`]: { body: { deliveries: [] } },
    [`GET /api/reports/${REPORT}/schedules`]: { body: { schedules: [], restricted: false } },
    "POST /api/schedules/preview": { body: { next: [] } },
    "GET /api/destinations": user.role === "admin" ? list : names,
    ...extra,
  } as Parameters<typeof mockApi>[0]);
}
const preview = () => screen.getByRole("complementary", { name: "Preview" });

describe("File › Destinations", () => {
  test("admins see settings and which secrets are set, never their values", async () => {
    api(admin);
    renderApp("/admin/destinations");
    await screen.findByRole("row", { name: /^Company mail/ });
    expect(within(preview()).getByText("smtp.corp.example:465")).toBeTruthy();
    expect(within(preview()).getByText("corp.example")).toBeTruthy();
    expect(within(preview()).getByText("Set")).toBeTruthy();
    await userEvent.click(within(preview()).getByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    expect((within(dialog).getByLabelText("Password") as HTMLInputElement).value).toBe("");
    expect(within(dialog).getByText("Set. Leave empty to keep it.")).toBeTruthy();
  });

  for (const user of [editor, viewer])
    test(`${user.role}s have no entry and get not-authorised on its address`, async () => {
      const calls = api(user);
      renderApp("/admin/destinations");
      expect(await screen.findByText("You're not authorised to view this page")).toBeTruthy();
      expect(
        within(screen.getByRole("navigation", { name: "File" })).queryByRole("link", {
          name: "Destinations",
        }),
      ).toBeNull();
      expect(calls.some((c) => c.path === "/api/destinations")).toBe(false);
    });

  test("editing keeps a secret unless it is entered; a new server needs it again", async () => {
    const calls = api(admin, {
      [`PUT /api/destinations/${MAIL}`]: { body: { destination: destinations[0] } },
    });
    renderApp(`/admin/destinations?selected=${MAIL}`);
    await screen.findByRole("row", { name: /^Company mail/ });
    await userEvent.click(within(preview()).getByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    const password = within(dialog).getByLabelText("Password") as HTMLInputElement;
    expect(password.required).toBe(false);
    fireEvent.change(within(dialog).getByLabelText("Mail server"), {
      target: { value: "other.example" },
    });
    expect(password.required).toBe(true);
    expect(within(dialog).getByText("Enter it again.")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("Mail server"), {
      target: { value: "smtp.corp.example" },
    });
    fireEvent.change(within(dialog).getByLabelText("Security"), { target: { value: "starttls" } });
    expect(password.required).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Security"), { target: { value: "implicit" } });
    fireEvent.change(within(dialog).getByLabelText(/^From name/), { target: { value: "BI" } });
    await userEvent.click(within(dialog).getByRole("button", { name: "Save destination" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    const body = calls.find((c) => c.method === "PUT")?.body as Record<string, unknown>;
    expect(body).not.toHaveProperty("password");
    expect(body).toMatchObject({
      type: "email",
      config: { host: "smtp.corp.example", fromName: "BI", allowedDomains: ["corp.example"] },
    });
  });

  test("a webhook is added with its secrets in password fields", async () => {
    const calls = api(admin, {
      "POST /api/destinations": { status: 201, body: { destination: destinations[2] } },
    });
    renderApp("/admin/destinations");
    await screen.findByRole("row", { name: /^Company mail/ });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "New destination" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Type"), { target: { value: "webhook" } });
    await user.type(within(dialog).getByLabelText("Name"), "Ops");
    for (const [label, value] of [
      ["Address", "https://hooks.example/x"],
      ["Signing secret", "0123456789abcdef"],
    ] as const) {
      const input = within(dialog).getByLabelText(label) as HTMLInputElement;
      expect(input.type).toBe("password");
      await user.type(input, value);
    }
    await user.click(within(dialog).getByRole("button", { name: "Add destination" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      type: "webhook",
      name: "Ops",
      enabled: true,
      address: "https://hooks.example/x",
      signingSecret: "0123456789abcdef",
    });
  });

  test("Test shows success or the failure category", async () => {
    let ok = true;
    const calls = api(admin, {
      [`POST /api/destinations/${MAIL}/test`]: () => ({
        body: ok
          ? { ok: true, category: null, message: "Sent" }
          : { ok: false, category: "rejected", message: "The mail server rejected the message" },
      }),
    });
    renderApp(`/admin/destinations?selected=${MAIL}`);
    await screen.findByRole("row", { name: /^Company mail/ });
    const user = userEvent.setup();
    await user.click(within(preview()).getByRole("button", { name: "Test" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Send to"), "me@corp.example");
    await user.click(within(dialog).getByRole("button", { name: "Send test" }));
    expect(await within(dialog).findByText("Test message sent")).toBeTruthy();
    expect(calls.find((c) => c.path.endsWith("/test"))?.body).toEqual({
      recipient: "me@corp.example",
    });
    ok = false;
    await user.click(within(dialog).getByRole("button", { name: "Send test" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "The mail server rejected the message",
    );
  });

  test("disable keeps the settings; a refused delete shows why", async () => {
    const calls = api(admin, {
      [`PUT /api/destinations/${MAIL}`]: { body: { destination: destinations[0] } },
      [`DELETE /api/destinations/${MAIL}`]: {
        status: 409,
        body: {
          error: {
            code: "destination_in_use",
            message: "2 schedules use this destination; disable it instead",
          },
        },
      },
    });
    renderApp(`/admin/destinations?selected=${MAIL}`);
    await screen.findByRole("row", { name: /^Company mail/ });
    const user = userEvent.setup();
    await user.click(within(preview()).getByRole("button", { name: "Disable" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
      type: "email",
      name: "Company mail",
      enabled: false,
      config: destinations[0]?.email,
    });
    await user.click(within(preview()).getByRole("button", { name: "Delete" }));
    const ask = await screen.findByRole("dialog");
    await user.click(within(ask).getByRole("button", { name: "Delete destination" }));
    expect((await screen.findAllByText(/2 schedules use this destination/)).length).toBeGreaterThan(
      0,
    );
  });

  test("missing settings are named and nothing can be added without the key", async () => {
    api(admin, {
      "GET /api/destinations": {
        body: { destinations: [], missingSettings: ["QUACKUI_SECRET_KEY"] },
      },
    });
    renderApp("/admin/destinations");
    expect(await screen.findByText(/Set QUACKUI_SECRET_KEY for this installation/)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "New destination" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe("Schedule deliveries and alerts", () => {
  const open = async (over: Partial<Schedule> | "new", restricted = false, user = editor) => {
    const calls = api(user, {
      [`GET /api/reports/${REPORT}/schedules`]: {
        body: { schedules: over === "new" ? [] : [schedule(over)], restricted },
      },
      [`POST /api/reports/${REPORT}/schedules`]: { status: 201, body: { schedule: schedule() } },
      [`PUT /api/schedules/${SCHEDULE}`]: { body: { schedule: schedule() } },
    });
    renderApp(`/reports/${REPORT}?pane=schedules`);
    const name = over === "new" ? /Add schedule/ : "Edit Morning";
    await userEvent.click(await screen.findByRole("button", { name }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(within(dialog).queryByText("Loading destinations…")).toBeNull());
    return { calls, dialog, ui: within(dialog) };
  };
  const sent = async (calls: ReturnType<typeof mockApi>) => {
    const find = () =>
      calls.find(
        (c) =>
          /schedules(\/|$)/.test(c.path) &&
          /PUT|POST/.test(c.method) &&
          !c.path.endsWith("preview"),
      );
    await waitFor(() => expect(find()).toBeTruthy());
    return find()?.body as Record<string, unknown>;
  };

  test("an editor adds an email with files and an alert", async () => {
    const { calls, ui } = await open("new");
    const user = userEvent.setup();
    await user.type(ui.getByLabelText("Name"), "Daily");
    await user.click(ui.getByRole("button", { name: /Add delivery/ }));
    const d = within(ui.getByRole("group", { name: "Delivery 1" }));
    // Disabled destinations aren't offered, and it can't be saved before it has a recipient.
    expect(d.queryByRole("option", { name: /Ops hook/ })).toBeNull();
    const save = ui.getByRole("button", { name: "Add schedule" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.type(d.getByLabelText("Recipients"), "ann@corp.example, bob@corp.example");
    await user.click(d.getByLabelText("PDF"));
    await user.click(d.getByLabelText("By category"));
    await user.click(d.getByLabelText(/Tell them when a run fails/));

    await user.click(ui.getByLabelText("Send only when a value meets a condition"));
    expect(save.disabled).toBe(true);
    const a = within(ui.getByRole("region", { name: "Alert" }));
    // Only a block that shows a number can be watched.
    expect(a.getAllByRole("option", { name: "By category" })).toHaveLength(1);
    expect(a.queryByRole("option", { name: "Names" })).toBeNull();
    fireEvent.change(a.getByLabelText("Condition"), { target: { value: "between" } });
    await user.type(a.getByLabelText("From"), "0.5");
    await user.type(a.getByLabelText("To"), "12345678901234567890.5");
    await user.click(save);
    expect(await sent(calls)).toMatchObject({
      name: "Daily",
      deliveries: [
        {
          destinationId: MAIL,
          recipients: ["ann@corp.example", "bob@corp.example"],
          channel: null,
          content: { pdf: true, xlsx: false, csv: ["t"], data: [] },
          failureNotices: true,
        },
      ],
      alert: {
        blockId: "t",
        measure: "m:qty",
        op: "between",
        values: [0.5, "12345678901234567890.5"],
        mode: "on_change",
      },
    });
  });

  test("a Slack delivery takes a channel; what its type doesn't use isn't sent", async () => {
    const { calls, ui } = await open("new");
    const user = userEvent.setup();
    await user.type(ui.getByLabelText("Name"), "Chat");
    await user.click(ui.getByRole("button", { name: /Add delivery/ }));
    const d = within(ui.getByRole("group", { name: "Delivery 1" }));
    await user.type(d.getByLabelText("Recipients"), "ann@corp.example");
    fireEvent.change(d.getByLabelText("Destination"), { target: { value: CHAT } });
    await user.type(d.getByLabelText("Channel"), "#sales");
    await user.click(ui.getByRole("button", { name: "Add schedule" }));
    expect(await sent(calls)).toMatchObject({
      deliveries: [{ destinationId: CHAT, recipients: [], channel: "#sales" }],
    });
  });

  test("another editor is told they become the owner; untouched deliveries keep their ids", async () => {
    const { calls, ui } = await open({
      owner: { id: admin.id, displayName: "Administrator" },
      deliveries: [
        {
          id: uuid(300),
          destination: summaries[0] as (typeof summaries)[0],
          recipients: ["ann@corp.example"],
          channel: null,
          content: { pdf: true, xlsx: false, csv: [], data: [] },
          note: "Hi",
          failureNotices: false,
        },
      ],
      alert: alertResult.alert,
    });
    expect(ui.getByText("Ownership will change")).toBeTruthy();
    expect(ui.getByText(/So will its alert and what it delivers/)).toBeTruthy();
    // What wasn't touched stays out of the save.
    const user = userEvent.setup();
    await user.type(ui.getByLabelText("Note (optional)"), "!");
    await user.click(ui.getByRole("button", { name: "Save schedule" }));
    const body = await sent(calls);
    expect(body).toMatchObject({
      deliveries: [{ id: uuid(300), recipients: ["ann@corp.example"], note: "Hi!" }],
    });
    expect(body).not.toHaveProperty("alert");
  });

  test("what was not touched is left out, so the server keeps what it has", async () => {
    const { calls, ui } = await open({
      // Both no longer fit, which doesn't stop an unrelated change.
      deliveries: [
        {
          id: uuid(300),
          destination: { ...(summaries[0] as (typeof summaries)[0]), id: uuid(999) },
          recipients: ["ann@old.example"],
          channel: null,
          content: { pdf: true, xlsx: false, csv: [], data: [] },
          note: "",
          failureNotices: false,
        },
      ],
      alert: { ...alertResult.alert, blockId: "gone" },
      alertProblem: "The block is gone",
    });
    await userEvent.click(ui.getByRole("button", { name: "Save schedule" }));
    const body = await sent(calls);
    expect(body).not.toHaveProperty("deliveries");
    expect(body).not.toHaveProperty("alert");
  });

  test("on a secured model it says what ineligible targets get", async () => {
    const { ui } = await open("new", true);
    const user = userEvent.setup();
    expect(ui.queryByText("Row security is on for this model")).toBeNull();
    await user.click(ui.getByRole("button", { name: /Add delivery/ }));
    expect(ui.getByText(/everyone else get a link only/)).toBeTruthy();
    await user.click(ui.getByLabelText("Send only when a value meets a condition"));
    expect(ui.getByText(/everyone else get nothing/)).toBeTruthy();
    expect(ui.queryByText(/get a link only/)).toBeNull();
  });

  test("an alert needs a delivery", async () => {
    const { ui } = await open("new");
    const user = userEvent.setup();
    await user.type(ui.getByLabelText("Name"), "Daily");
    await user.click(ui.getByLabelText("Send only when a value meets a condition"));
    await user.type(ui.getByLabelText("Value"), "5");
    expect(ui.getByText("Add a delivery for the alert to send to.")).toBeTruthy();
    expect((ui.getByRole("button", { name: "Add schedule" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  test("a report opens from File › Reports, which lists the same schedules", async () => {
    api(editor, {
      [`GET /api/reports/${REPORT}/schedules`]: {
        body: { schedules: [schedule()], restricted: false },
      },
    });
    renderApp("/reports");
    const row = await screen.findByRole("row", { name: /^Sales overview/ });
    const user = userEvent.setup();
    await user.click(row);
    await within(preview()).findByText("Morning");
    await user.dblClick(row);
    await user.click(await screen.findByRole("tab", { name: /^Schedules/ }));
    expect(await screen.findByRole("button", { name: "Edit Morning" })).toBeTruthy();
  });

  test("the Schedules tab shows the alert, its last outcome and what no longer fits", async () => {
    api(viewer, {
      [`GET /api/reports/${REPORT}/schedules`]: {
        body: {
          schedules: [
            schedule({
              deliveries: undefined,
              alert: alertResult.alert,
              alertText: alertResult.condition,
              lastAlert: { runId: RUN, outcome: "not_evaluated", reason: "block_failed", at },
              alertProblem: "The alert's block is no longer in the report",
            }),
            schedule({
              id: uuid(105),
              name: "Evening",
              alert: alertResult.alert,
              alertText: alertResult.condition,
              lastAlert: null,
              deliveries: [
                {
                  id: uuid(300),
                  destination: summaries[0] as (typeof summaries)[0],
                  recipients: ["a@corp.example"],
                  channel: null,
                  content: { pdf: false, xlsx: false, csv: [], data: [] },
                  note: "",
                  failureNotices: false,
                },
              ],
            }),
          ],
          restricted: true,
        },
      },
    });
    renderApp(`/reports/${REPORT}?pane=schedules`);
    expect(await screen.findAllByText(`Alert: ${alertResult.condition}`)).toHaveLength(2);
    expect(screen.getByText("Couldn’t be checked")).toBeTruthy();
    expect(screen.getByText("its block failed")).toBeTruthy();
    expect(screen.getByText("The alert's block is no longer in the report")).toBeTruthy();
    expect(screen.getByText(/1 delivery/)).toBeTruthy();
    // No outcome is shown for the schedule whose run the viewer may not read.
    expect(screen.queryByText("Condition met")).toBeNull();
    expect(screen.queryByText("Not met")).toBeNull();
  });
});

describe("Run deliveries", () => {
  const sendButton = () => screen.findByRole("button", { name: "Send" });

  test("an editor sends a run and sees it in the history", async () => {
    const pending = delivery({
      trigger: "manual",
      destination: { id: CHAT, name: "Team chat", type: "slack" },
      target: "#sales",
      schedule: null,
      sender: { id: editor.id, displayName: "Ed" },
      status: "pending",
      mode: null,
      attempts: [],
    });
    const calls = api(editor, {
      [`GET /api/runs/${RUN}`]: { body: { run: run({ restricted: true }) } },
      [`POST /api/runs/${RUN}/deliveries`]: { status: 202, body: { deliveries: [pending] } },
    });
    renderApp(`/runs/${RUN}`);
    const user = userEvent.setup();
    await user.click(await sendButton());
    const dialog = await screen.findByRole("dialog");
    const ui = within(dialog);
    fireEvent.change(await ui.findByLabelText("Destination"), { target: { value: CHAT } });
    expect(ui.getByText(/everyone else get a link only/)).toBeTruthy();
    const send = ui.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    await user.type(ui.getByLabelText("Channel"), "#sales");
    await user.click(ui.getByLabelText("PDF"));
    await user.click(send);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      destinationId: CHAT,
      recipients: [],
      channel: "#sales",
      content: { pdf: true, xlsx: false, csv: [], data: [] },
      note: "",
    });
    const item = await screen.findByRole("listitem", { name: "Delivery to #sales" });
    expect(within(item).getByText("Pending")).toBeTruthy();
    expect(within(item).getByText(/Sent by Ed/)).toBeTruthy();
  });

  test("history shows reasons, omissions and attempts; a failed delivery can be retried", async () => {
    const failed = delivery({
      id: uuid(202),
      target: "bad@corp.example",
      status: "failed",
      mode: null,
      reason: { code: "rejected", message: "The mail server rejected the message" },
      attempts: [
        { at, outcome: "retry", error: { code: "timeout", message: "It took too long" } },
        {
          at: "2026-01-01T00:01:00.000Z",
          outcome: "failed",
          error: { code: "rejected", message: "The mail server rejected the message" },
        },
      ],
    });
    const linkOnly = delivery({
      mode: "link_only",
      modeReason: { code: "recipient_not_allowed", message: "The account isn't allowed" },
      omitted: ["The PDF was left out: it's too large"],
    });
    const calls = api(editor, {
      [`GET /api/runs/${RUN}/deliveries`]: { body: { deliveries: [linkOnly, failed] } },
      [`POST /api/deliveries/${failed.id}/retry`]: {
        body: {
          deliveries: [linkOnly, { ...failed, status: "pending", reason: null, finishedAt: null }],
        },
      },
    });
    renderApp(`/runs/${RUN}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: /Deliveries/ }));
    const one = within(await screen.findByRole("listitem", { name: /ann@corp/ }));
    expect(one.getByText("Link only")).toBeTruthy();
    expect(one.getByText("The account isn't allowed")).toBeTruthy();
    expect(one.getByText("The PDF was left out: it's too large")).toBeTruthy();
    expect(one.queryByRole("button", { name: /Retry/ })).toBeNull();
    const two = within(screen.getByRole("listitem", { name: /bad@corp/ }));
    expect(two.getByText("2 attempts")).toBeTruthy();
    expect(two.getAllByText(/rejected the message/).length).toBeGreaterThan(0);
    await user.click(two.getByRole("button", { name: "Retry delivery to bad@corp.example" }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith("/retry"))).toBe(true));
    expect(await two.findByText("Pending")).toBeTruthy();
  });

  for (const [who, user, over] of [
    ["viewers", viewer, { canSend: false }],
    ["view-only editors", editor, { canSend: false }],
    ["editors with other rows", editor, { canSend: false, dataWithheld: true, alert: null }],
  ] as const)
    test(`${who} can't send and see no history or request for it`, async () => {
      const calls = api(user, { [`GET /api/runs/${RUN}`]: { body: { run: run(over) } } });
      renderApp(`/runs/${RUN}`);
      const send = await sendButton();
      await waitFor(() =>
        expect(send.getAttribute("aria-disabled") ?? send.hasAttribute("disabled")).toBeTruthy(),
      );
      await userEvent.click(send);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("tab", { name: /Deliveries/ })).toBeNull();
      expect(calls.some((c) => c.path.includes("deliveries"))).toBe(false);
      if ("dataWithheld" in over) expect(screen.queryByText(/Alert condition/)).toBeNull();
    });

  test("the alert's outcome is shown", async () => {
    api(viewer, {
      [`GET /api/runs/${RUN}`]: { body: { run: run({ alert: alertResult, canSend: false }) } },
    });
    renderApp(`/runs/${RUN}`);
    expect(await screen.findByText("Alert condition met")).toBeTruthy();
    expect(screen.getByText(/12 values meet it/)).toBeTruthy();
    expect(screen.getByText(/Category: Toys/)).toBeTruthy();
    expect(screen.getByText("…and 11 more")).toBeTruthy();
  });
});

describe("Browser commands", () => {
  const { help, invoke } = browserCommands.facade;

  test("destination commands follow roles and never return secrets", async () => {
    api(admin, {
      "POST /api/destinations": {
        status: 400,
        body: {
          error: {
            code: "invalid_destination",
            message: "no https://hooks.example/secret-token",
            details: { address: "https://hooks.example/secret-token" },
          },
        },
      },
    });
    renderApp("/admin/destinations");
    await screen.findByRole("row", { name: /^Company mail/ });
    expect(await invoke("destinations.list")).toMatchObject({ ok: true });
    const result = await invoke("destinations.create", {
      type: "webhook",
      name: "Ops",
      address: "https://hooks.example/secret-token",
      signingSecret: "0123456789abcdef",
    });
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_destination" } });
    expect(JSON.stringify(result)).not.toContain("secret-token");
    // Checked before any request, without repeating the input.
    const bad = await invoke("destinations.create", { type: "slack", name: "", token: "xoxb-1" });
    expect(bad).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(JSON.stringify(bad)).not.toContain("xoxb-1");
  });

  test("editors list, send and retry; viewers do none of it", async () => {
    const calls = api(editor, {
      [`POST /api/runs/${RUN}/deliveries`]: { status: 202, body: { deliveries: [delivery()] } },
      [`GET /api/runs/${RUN}/deliveries`]: { body: { deliveries: [delivery()] } },
      [`POST /api/deliveries/${uuid(201)}/retry`]: { body: { deliveries: [delivery()] } },
    });
    renderApp("/reports");
    await screen.findByRole("heading", { name: "Reports" });
    expect(await invoke("destinations.list")).toMatchObject({ ok: true });
    for (const id of ["destinations.create", "destinations.update", "destinations.test"])
      expect(help(id)).toMatchObject({ available: false, reason: { code: "forbidden" } });
    expect(
      await invoke("runs.send", { runId: RUN, delivery: { destinationId: MAIL } }),
    ).toMatchObject({ ok: true });
    expect(await invoke("runs.deliveries", { runId: RUN })).toMatchObject({ ok: true });
    // Another run's delivery is refused before anything is sent.
    expect(await invoke("runs.retryDelivery", { runId: RUN, deliveryId: uuid(777) })).toMatchObject(
      { ok: false, error: { code: "not_found" } },
    );
    expect(await invoke("runs.retryDelivery", { runId: RUN, deliveryId: uuid(201) })).toMatchObject(
      { ok: true },
    );
    expect(calls.some((c) => c.path.endsWith("/retry"))).toBe(true);
    cleanup();
    api(viewer);
    renderApp("/reports");
    await screen.findByRole("heading", { name: "Reports" });
    for (const id of ["destinations.list", "runs.send", "runs.deliveries", "runs.retryDelivery"])
      expect(help(id)).toMatchObject({ available: false, reason: { code: "forbidden" } });
  });

  test("a schedule command carries deliveries and an alert", async () => {
    const calls = api(editor, {
      [`POST /api/reports/${REPORT}/schedules`]: { status: 201, body: { schedule: schedule() } },
    });
    renderApp("/reports");
    await screen.findByRole("heading", { name: "Reports" });
    expect(
      await invoke("schedules.create", {
        reportId: REPORT,
        schedule: {
          name: "Daily",
          cron: "0 7 * * *",
          timezone: "UTC",
          deliveries: [{ destinationId: MAIL, recipients: ["a@corp.example"] }],
          alert: alertResult.alert,
        },
      }),
    ).toMatchObject({ ok: true });
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({
      deliveries: [{ destinationId: MAIL }],
      alert: alertResult.alert,
    });
  });
});
