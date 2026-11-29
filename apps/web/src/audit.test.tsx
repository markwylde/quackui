import { afterEach, describe, expect, test } from "bun:test";
import { AUDIT_ACTIONS, type AuditEntry, type User } from "@quackui/shared";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { ACTION_LABEL, actionLabel, dayStart, detailText, entryDetails, isDay } from "./lib/audit";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

const { help, invoke } = browserCommands.facade;

afterEach(() => cleanup());

const editor: User = { ...admin, role: "editor", displayName: "Ed" };
const entry = (extra: Partial<AuditEntry> = {}): AuditEntry => ({
  id: "1",
  at: "2026-05-01T10:00:00.000Z",
  actor: { kind: "user", id: admin.id, name: "Administrator", email: admin.email },
  action: "user.update",
  outcome: "success",
  target: { type: "user", id: viewer.id, name: viewer.email },
  ip: "203.0.113.9",
  details: { changes: { role: { from: "viewer", to: "editor" } } },
  ...extra,
});
const refused = entry({
  id: "2",
  actor: { kind: "anonymous", id: null, name: null, email: null },
  action: "auth.sign_in",
  outcome: "failure",
  target: { type: "user", id: null, name: "mallory@evil.test" },
  details: { method: "password", reason: "unknown_email" },
});

type Handlers = Parameters<typeof mockApi>[0];
function api(user: User, extra: Handlers = {}, settings: number | null = 365) {
  return mockApi({
    "GET /api/auth/me": { body: { user } },
    "GET /api/health": healthReady,
    "GET /api/users": { body: { users: [admin, viewer] } },
    "GET /api/audit": { body: { entries: [entry(), refused], next: null } },
    "GET /api/audit/settings": { body: { retentionDays: settings } },
    ...extra,
  });
}
const preview = () => screen.getByRole("complementary", { name: "Preview" });
const listCalls = (calls: ReturnType<typeof mockApi>) =>
  calls.filter((c) => c.method === "GET" && c.path === "/api/audit");
const asked = (calls: ReturnType<typeof mockApi>) =>
  new URLSearchParams(listCalls(calls).at(-1)?.search ?? "");

describe("audit words", () => {
  test("every action has a label; an unknown one shows itself", () => {
    for (const a of Object.values(AUDIT_ACTIONS).flat()) expect(ACTION_LABEL[a]).toBeString();
    expect(actionLabel({ action: "future.thing", outcome: "success" })).toBe("future.thing");
    expect(actionLabel({ action: "toString", outcome: "success" })).toBe("toString");
    expect(actionLabel({ action: "auth.sign_in", outcome: "failure" })).toBe("Sign-in refused");
    expect(actionLabel({ action: "delivery.result", outcome: "success" })).toBe("Delivered");
  });

  test("details read in words, whatever their shape", () => {
    expect(entryDetails({ changes: { retentionDays: { from: 365, to: null } } }).changes).toEqual([
      { field: "retentionDays", from: "365", to: "Forever" },
    ]);
    expect(
      entryDetails({ changes: { grants: { from: [], to: ["a: edit"], unchanged: 60 } } }).changes,
    ).toEqual([{ field: "grants", from: "None", to: "a: edit", unchanged: "60 others unchanged" }]);
    expect(detailText({ from: "2026-01-01", values: [2024] })).toBe(
      "From: 2026-01-01 · Values: 2024",
    );
    expect(detailText([])).toBe("None");
    expect(detailText(["a", "b"])).toBe("a, b");
    expect(detailText({ unrestricted: true })).toBe("Unrestricted: Yes");
    expect(detailText({ conditions: [{ values: ["UK"], valueCount: 1 }] })).toBe(
      "Conditions: Values: UK · Number of values: 1",
    );
    expect(entryDetails({ changes: "odd", truncated: true }).rest).toEqual([
      { field: "truncated", value: "Yes" },
    ]);
  });

  test("a day's bounds are local, whatever its length", () => {
    const tz = process.env.TZ;
    process.env.TZ = "Europe/London";
    try {
      const hours = (day: string) =>
        (Date.parse(dayStart(day, 1) as string) - Date.parse(dayStart(day) as string)) / 3_600_000;
      expect(hours("2026-03-29")).toBe(23);
      expect(hours("2026-10-25")).toBe(25);
      expect(hours("2026-06-01")).toBe(24);
      expect(dayStart("2026-06-01")).toBe("2026-05-31T23:00:00.000Z");
      expect(dayStart("2026-12-31", 1)).toBe("2027-01-01T00:00:00.000Z");
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
    for (const bad of ["2026-02-31", "2026-13-01", "x", "", "0001-01-01"])
      expect(isDay(bad)).toBe(false);
    expect(dayStart("2026-02-31")).toBeUndefined();
  });
});

describe("File › Audit log", () => {
  test("lists entries and shows what changed", async () => {
    api(admin);
    renderApp("/admin/audit");
    await screen.findByRole("row", { name: /^Changed user v@x.io, Administrator/ });
    const p = within(preview());
    expect(p.getByText("Role")).toBeTruthy();
    expect(p.getByText("viewer", { exact: false }).textContent).toContain("editor");
    expect(p.getByText("203.0.113.9")).toBeTruthy();
    expect(await screen.findByText(/Entries are kept for 365 days/)).toBeTruthy();
    await userEvent.click(screen.getByRole("row", { name: /^Sign-in refused mallory/ }));
    expect(within(preview()).getAllByText("Not signed in").length).toBe(1);
    expect(within(preview()).getByText("unknown_email")).toBeTruthy();
  });

  for (const user of [editor, viewer])
    test(`${user.role}s have no entry and get not-authorised on its address`, async () => {
      const calls = api(user);
      renderApp("/admin/audit");
      expect(await screen.findByText("You're not authorised to view this page")).toBeTruthy();
      expect(
        within(screen.getByRole("navigation", { name: "File" })).queryByRole("link", {
          name: "Audit log",
        }),
      ).toBeNull();
      expect(calls.some((c) => c.path.startsWith("/api/audit"))).toBe(false);
    });

  test("filters live in the address, all but the search text", async () => {
    const calls = api(admin);
    const { router } = renderApp(
      `/admin/audit?kind=access&person=${viewer.id}&from=2026-05-01&to=2026-05-02&outcome=nonsense`,
    );
    await screen.findByRole("row", { name: /^Changed user/ });
    expect(asked(calls).get("kind")).toBe("access");
    expect(asked(calls).get("actorId")).toBe(viewer.id);
    expect(asked(calls).get("outcome")).toBeNull();
    expect(asked(calls).get("from")).toBe(dayStart("2026-05-01") as string);
    expect(asked(calls).get("to")).toBe(dayStart("2026-05-03") as string);
    await userEvent.selectOptions(screen.getByLabelText("Result"), "failure");
    await waitFor(() => expect(asked(calls).get("outcome")).toBe("failure"));
    expect(router.state.location.search).toContain("outcome=failure");
    await userEvent.type(screen.getByLabelText("Search the audit log"), "mallory");
    await waitFor(() => expect(asked(calls).get("q")).toBe("mallory"));
    expect(router.state.location.search).not.toContain("mallory");
    expect(listCalls(calls).some((c) => /q=mal(&|$)/.test(c.search ?? ""))).toBe(false);
  });

  test("nothing matches, and nothing recorded", async () => {
    api(admin, { "GET /api/audit": { body: { entries: [], next: null } } });
    renderApp("/admin/audit?kind=export");
    expect(await screen.findByText("No entries match these filters.")).toBeTruthy();
    cleanup();
    api(admin, { "GET /api/audit": { body: { entries: [], next: null } } });
    renderApp("/admin/audit");
    expect(await screen.findByText("Nothing has been recorded yet.")).toBeTruthy();
  });

  test("more entries load after the last one", async () => {
    const cursor = "2026-05-01T10:00:00.000000Z|2";
    const calls = api(admin, {
      "GET /api/audit": ({ search }) => ({
        body: search?.includes("before=")
          ? {
              entries: [entry({ id: "3", target: { type: "user", id: null, name: "old@x.io" } })],
              next: null,
            }
          : { entries: [entry(), refused], next: cursor },
      }),
    });
    renderApp("/admin/audit");
    await userEvent.click(await screen.findByRole("button", { name: "Load more" }));
    expect(await screen.findByRole("row", { name: /old@x.io/ })).toBeTruthy();
    expect(asked(calls).get("before")).toBe(cursor);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  test("export sends the filters; a refusal says why", async () => {
    let tooMany = false;
    const calls = api(admin, {
      "POST /api/audit/export": () =>
        tooMany
          ? {
              status: 413,
              body: {
                error: { code: "audit_export_too_large", message: "Please narrow the filters" },
              },
            }
          : new Response("a,b\r\n", {
              headers: {
                "content-type": "text/csv",
                "content-disposition": 'attachment; filename="Audit log.csv"',
              },
            }),
    });
    renderApp("/admin/audit?kind=export");
    await screen.findByRole("row", { name: /^Changed user/ });
    const button = screen.getByRole("button", { name: "Export CSV" });
    const before = listCalls(calls).length;
    await userEvent.click(button);
    await waitFor(() =>
      expect(calls.find((c) => c.method === "POST")?.body).toEqual({ kind: "export" }),
    );
    // The export is a new entry.
    await waitFor(() => expect(listCalls(calls).length).toBeGreaterThan(before));
    tooMany = true;
    await userEvent.click(await screen.findByRole("button", { name: "Export CSV" }));
    expect(await screen.findByText("Please narrow the filters")).toBeTruthy();
  });

  describe("retention", () => {
    const puts = (calls: ReturnType<typeof mockApi>) => calls.filter((c) => c.method === "PUT");
    const open = async () => {
      await screen.findByRole("row", { name: /^Changed user/ });
      const button = screen.getByRole("button", { name: "Retention…" });
      await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
      await userEvent.click(button);
      return screen.findByRole("dialog");
    };
    const setDays = async (d: HTMLElement, v: string) => {
      const input = within(d).getByLabelText("Days to keep entries");
      await userEvent.clear(input);
      await userEvent.type(input, v);
    };

    test("shortening asks first; keeping longer doesn't", async () => {
      const calls = api(admin, {
        "PUT /api/audit/settings": ({ body }) => ({
          body: { retentionDays: (body as { retentionDays: number }).retentionDays },
        }),
      });
      renderApp("/admin/audit");
      const d = await open();
      await setDays(d, "7");
      expect(within(d).getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
      await setDays(d, "90");
      await userEvent.click(within(d).getByRole("button", { name: "Save" }));
      expect(
        await within(d).findByText(/older than 90 days will be deleted for good/),
      ).toBeTruthy();
      expect(puts(calls)).toHaveLength(0);
      await userEvent.click(within(d).getByRole("button", { name: "Back" }));
      await userEvent.click(within(d).getByRole("button", { name: "Save" }));
      await userEvent.click(within(d).getByRole("button", { name: "Delete older entries" }));
      await waitFor(() =>
        expect(puts(calls)[0]?.body).toEqual({ retentionDays: 90, expected: 365 }),
      );
      expect(await screen.findByText(/Entries are kept for 90 days/)).toBeTruthy();

      const again = await open();
      await userEvent.click(within(again).getByLabelText("Keep entries forever"));
      await userEvent.click(within(again).getByRole("button", { name: "Save" }));
      await waitFor(() =>
        expect(puts(calls)[1]?.body).toEqual({ retentionDays: null, expected: 90 }),
      );
    });

    test("someone else's change is shown and nothing is saved over it", async () => {
      const calls = api(admin, {
        "PUT /api/audit/settings": {
          status: 409,
          body: {
            error: {
              code: "retention_changed",
              message: "Someone else changed how long entries are kept",
              details: { retentionDays: 1000 },
            },
          },
        },
      });
      renderApp("/admin/audit");
      const d = await open();
      await setDays(d, "400");
      await userEvent.click(within(d).getByRole("button", { name: "Save" }));
      expect(await within(d).findByText(/Someone else changed/)).toBeTruthy();
      expect((within(d).getByLabelText("Days to keep entries") as HTMLInputElement).value).toBe(
        "1000",
      );
      // What lengthened before now shortens, so it asks.
      await setDays(d, "400");
      await userEvent.click(within(d).getByRole("button", { name: "Save" }));
      expect(await within(d).findByText(/older than 400 days/)).toBeTruthy();
      expect(puts(calls)).toHaveLength(1);
    });
  });
});

describe("Browser commands", () => {
  test("list, export and filter the page", async () => {
    const calls = api(admin, {
      "POST /api/audit/export": () =>
        new Response("a,b\r\n", {
          headers: {
            "content-type": "text/csv",
            "content-disposition": 'attachment; filename="Audit log.csv"',
          },
        }),
    });
    const { router } = renderApp("/admin/audit");
    await screen.findByRole("row", { name: /^Changed user/ });
    expect(await invoke("audit.list", { kind: "sign_in", outcome: "failure" })).toMatchObject({
      ok: true,
      value: { next: null },
    });
    expect(asked(calls).get("kind")).toBe("sign_in");
    expect(asked(calls).get("outcome")).toBe("failure");
    expect(await invoke("audit.list", { kind: "nope" })).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(await invoke("audit.export", { kind: "access" })).toMatchObject({
      ok: true,
      value: { fileName: "Audit log.csv", bytes: 5 },
    });
    expect(
      await invoke("workspace.filterList", { kind: "access", from: "2026-05-01" }),
    ).toMatchObject({ ok: true });
    await waitFor(() => expect(router.state.location.search).toContain("kind=access"));
    expect(router.state.location.search).toContain("from=2026-05-01");
    await waitFor(() =>
      expect((screen.getByLabelText("Kind") as HTMLSelectElement).value).toBe("access"),
    );
    expect(await invoke("workspace.filterList", { from: "2026-02-31" })).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
  });

  test("shortening retention waits for a decision; cancelling saves nothing", async () => {
    const calls = api(admin, {
      "PUT /api/audit/settings": ({ body }) => ({
        body: { retentionDays: (body as { retentionDays: number | null }).retentionDays },
      }),
    });
    renderApp("/admin/audit");
    await screen.findByRole("row", { name: /^Changed user/ });
    expect(await invoke("audit.settings")).toMatchObject({ value: { retentionDays: 365 } });
    const puts = () => calls.filter((c) => c.method === "PUT");
    const decide = async (button: string) => {
      const r = await invoke("audit.setRetention", { retentionDays: 90 });
      expect(r).toMatchObject({ ok: true, value: { state: "pending" } });
      const d = await screen.findByRole("dialog");
      expect(within(d).getByText(/older than 90 days/)).toBeTruthy();
      await userEvent.click(within(d).getByRole("button", { name: button }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    };
    await decide("Cancel");
    expect(puts()).toHaveLength(0);
    await decide("Delete older entries");
    await waitFor(() => expect(puts()[0]?.body).toEqual({ retentionDays: 90, expected: 365 }));
    expect(await invoke("audit.setRetention", { retentionDays: null })).toMatchObject({
      ok: true,
      value: { saved: true, retentionDays: null },
    });
    expect(await invoke("audit.setRetention", { retentionDays: 7 })).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
  });

  for (const user of [editor, viewer])
    test(`${user.role}s are refused and nothing is sent`, async () => {
      const calls = api(user);
      renderApp("/reports");
      await screen.findByRole("heading", { name: "Reports" });
      for (const [id, input] of [
        ["audit.list", {}],
        ["audit.export", {}],
        ["audit.settings", {}],
        ["audit.setRetention", { retentionDays: 90 }],
        ["workspace.openFile", { page: "audit" }],
      ] as const) {
        expect(await invoke(id, input)).toMatchObject({ ok: false, error: { code: "forbidden" } });
        if (id !== "workspace.openFile")
          expect(help(id)).toMatchObject({ available: false, reason: { code: "forbidden" } });
      }
      expect(calls.some((c) => c.path.startsWith("/api/audit"))).toBe(false);
    });
});
