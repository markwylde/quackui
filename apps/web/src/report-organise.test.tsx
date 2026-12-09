import { afterEach, describe, expect, test } from "bun:test";
import type { ReportSummary, User } from "@quackui/shared";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { browserCommands } from "./browser/commands";
import { hasTag, knownTags, matchLine } from "./components/report/organise";
import { ACTION_LABEL } from "./lib/audit";
import { admin, healthReady, mockApi, renderApp, viewer } from "./test/utils";

afterEach(() => cleanup());

const editor: User = { ...admin, id: "00000000-0000-4000-8000-000000000003", role: "editor" };
const MODEL = "44444444-4444-4444-8444-444444444444";
const OTHER_MODEL = "44444444-4444-4444-8444-444444444445";
const SHARED = "77777777-7777-4777-8777-777777777777";
const FINANCE = "77777777-7777-4777-8777-777777777778";
const id = (n: number) => `55555555-5555-4555-8555-55555555555${n}`;

const summary = (n: number, over: Partial<ReportSummary> = {}): ReportSummary => ({
  id: id(n),
  name: `Report ${n}`,
  description: null,
  model: { id: MODEL, name: "Retail" },
  folder: { id: SHARED, name: "Shared" },
  permission: "edit",
  blockCount: 0,
  revision: 1,
  createdBy: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedBy: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
  tags: [],
  favourite: false,
  ...over,
});

function setup(user: User, reports: ReportSummary[], extra: Parameters<typeof mockApi>[0] = {}) {
  const detail = (r: ReportSummary) => ({
    report: {
      ...r,
      definition: { filters: [], layout: { mode: "free", snap: true }, blocks: [] },
      modelVersion: 1,
    },
  });
  return mockApi({
    "GET /api/auth/me": { body: { user } },
    "GET /api/health": healthReady,
    "GET /api/folders": { body: { folders: [] } },
    "GET /api/models": { body: { models: [] } },
    "GET /api/sources": { body: { sources: [] } },
    "GET /api/runs": { body: { runs: [], nextCursor: null } },
    "GET /api/reports": ({ search }) => {
      const q = new URLSearchParams(search ?? "").get("q");
      if (!q) return { body: { reports } };
      // A stand-in for the server: a content match on "churn".
      return {
        body: {
          reports: reports
            .filter((r) => q === "churn" && r.id === id(2))
            .map((r) => ({ ...r, match: { in: "text", text: "Churn by month" } })),
        },
      };
    },
    ...Object.fromEntries(
      reports.flatMap((r) => [
        [`GET /api/reports/${r.id}`, { body: detail(r) }],
        [`GET /api/reports/${r.id}/schedules`, { body: { schedules: [] } }],
      ]),
    ),
    ...extra,
  });
}

describe("organising helpers", () => {
  test("known tags are unique ignoring case and sorted; tag matching ignores case", () => {
    expect(knownTags([{ tags: ["ops", "Finance"] }, { tags: ["finance", "Board"] }])).toEqual([
      "Board",
      "Finance",
      "ops",
    ]);
    expect(hasTag({ tags: ["Finance"] }, "FINANCE")).toBe(true);
    expect(hasTag({ tags: ["Finance"] }, "Fin")).toBe(false);
  });

  test("match lines name the place, and nothing for a name match", () => {
    expect(matchLine({ in: "text", text: "Churn by month" })).toBe("Text: Churn by month");
    expect(matchLine({ in: "name", text: "Sales" })).toBeNull();
    expect(matchLine(undefined)).toBeNull();
  });

  test("tag changes have an audit label", () => {
    expect(ACTION_LABEL["report.tags"]).toBe("Changed report tags");
  });
});

describe("File › Reports favourites, tags and search", () => {
  const reports = [
    summary(1, { name: "Sales overview", favourite: true, tags: ["Finance"] }),
    summary(2, { name: "Churn", tags: ["finance", "Ops"], folder: { id: FINANCE, name: "Fin" } }),
    summary(3, { name: "Stock", model: { id: OTHER_MODEL, name: "Stock" }, tags: ["Finance"] }),
  ];
  const names = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .map((r) => r.getAttribute("aria-label"));

  test("rows show stars and tags; Favourites and Tag filter the list", async () => {
    setup(viewer, reports);
    const user = userEvent.setup();
    renderApp("/reports");
    const row = await screen.findByRole("row", { name: "Sales overview" });
    expect(
      within(row)
        .getByRole("button", { name: "Favourite Sales overview" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(within(row).getByText("Finance")).toBeTruthy();

    await user.click(screen.getByRole("checkbox", { name: "Favourites" }));
    await waitFor(() => expect(names()).toEqual(["Sales overview"]));
    await user.click(screen.getByRole("checkbox", { name: "Favourites" }));

    const tag = screen.getByRole("combobox", { name: "Tag" }) as HTMLSelectElement;
    // Finance once, whatever its case on each report.
    expect([...tag.options].map((o) => o.value)).toEqual(["", "Finance", "Ops"]);
    await user.selectOptions(tag, "Finance");
    await waitFor(() => expect(names()).toEqual(["Sales overview", "Churn", "Stock"]));
    await user.selectOptions(screen.getByRole("combobox", { name: "Model" }), MODEL);
    await waitFor(() => expect(names()).toEqual(["Sales overview", "Churn"]));
  });

  test("?favourites=1 opens the list filtered to favourites", async () => {
    setup(viewer, reports);
    renderApp("/reports?favourites=1");
    await screen.findByRole("row", { name: "Sales overview" });
    expect(names()).toEqual(["Sales overview"]);
    expect((screen.getByRole("checkbox", { name: "Favourites" }) as HTMLInputElement).checked).toBe(
      true,
    );
  });

  test("the star marks a favourite without opening the report", async () => {
    const calls = setup(viewer, reports, {
      [`PUT /api/reports/${id(2)}/favourite`]: { status: 204 },
    });
    renderApp("/reports");
    const row = await screen.findByRole("row", { name: "Churn" });
    const star = within(row).getByRole("button", { name: "Favourite Churn" });
    fireEvent.doubleClick(star);
    fireEvent.click(star);
    await waitFor(() =>
      expect(calls.some((c) => c.method === "PUT" && c.path.endsWith("/favourite"))).toBe(true),
    );
    // No report document opened.
    expect(screen.queryByTestId("report-page")).toBeNull();
  });

  test("search asks the server and shows where it matched", async () => {
    const calls = setup(viewer, reports);
    const user = userEvent.setup();
    renderApp("/reports");
    await screen.findByRole("row", { name: "Churn" });
    await user.type(screen.getByRole("searchbox", { name: "Search reports" }), "churn");
    await waitFor(() => expect(names()).toEqual(["Churn"]));
    expect(screen.getByText("Text: Churn by month")).toBeTruthy();
    expect(calls.some((c) => c.search === "?q=churn")).toBe(true);
  });

  test("editors add and remove tags in the preview; viewers only see them", async () => {
    let tags = ["Finance"];
    const calls = setup(editor, [summary(1, { name: "Sales overview", tags })], {
      "GET /api/reports": () => ({
        body: { reports: [summary(1, { name: "Sales overview", tags })] },
      }),
      [`PUT /api/reports/${id(1)}/tags`]: ({ body }) => {
        tags = (body as { tags: string[] }).tags;
        return {
          body: {
            report: {
              ...summary(1, { name: "Sales overview", tags }),
              definition: { filters: [], layout: { mode: "free", snap: true }, blocks: [] },
              modelVersion: 1,
            },
          },
        };
      },
    });
    const user = userEvent.setup();
    renderApp("/reports");
    const preview = await screen.findByRole("complementary", { name: "Preview" });
    await user.type(within(preview).getByRole("combobox", { name: "New tag" }), "Monthly");
    await user.click(within(preview).getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
        tags: ["Finance", "Monthly"],
        expected: ["Finance"],
      }),
    );
    await within(preview).findByText("Monthly");
    await user.click(within(preview).getByRole("button", { name: "Remove tag Finance" }));
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "PUT").at(-1)?.body).toEqual({
        tags: ["Monthly"],
        expected: ["Finance", "Monthly"],
      }),
    );
  });

  test("a half-typed tag stays with its report when the selection moves", async () => {
    setup(editor, [summary(1, { name: "Sales overview" }), summary(2, { name: "Churn" })]);
    const user = userEvent.setup();
    renderApp("/reports");
    const preview = await screen.findByRole("complementary", { name: "Preview" });
    await user.type(within(preview).getByRole("combobox", { name: "New tag" }), "Finance");
    await user.click(screen.getByRole("row", { name: "Churn" }));
    await within(preview).findByRole("heading", { name: "Churn" });
    expect(
      (within(preview).getByRole("combobox", { name: "New tag" }) as HTMLInputElement).value,
    ).toBe("");
  });

  test("a tag change made from stale tags refreshes them and says so", async () => {
    let tags = ["Finance"];
    setup(editor, [summary(1, { name: "Sales overview", tags })], {
      "GET /api/reports": () => ({
        body: { reports: [summary(1, { name: "Sales overview", tags })] },
      }),
      [`PUT /api/reports/${id(1)}/tags`]: () => {
        tags = ["Finance", "Ops"];
        return {
          status: 409,
          body: {
            error: {
              code: "stale_tags",
              message: "Someone else changed this report's tags; check them and try again",
              details: { tags },
            },
          },
        };
      },
    });
    const user = userEvent.setup();
    renderApp("/reports");
    const preview = await screen.findByRole("complementary", { name: "Preview" });
    await user.type(within(preview).getByRole("combobox", { name: "New tag" }), "Monthly");
    await user.click(within(preview).getByRole("button", { name: "Add" }));
    expect(await within(preview).findByText(/Someone else changed/)).toBeTruthy();
    expect(await within(preview).findByText("Ops")).toBeTruthy();
  });

  test("a failed search says so instead of showing no matches", async () => {
    setup(viewer, reports, {
      "GET /api/reports": ({ search }) =>
        search?.includes("q=")
          ? { status: 500, body: { error: { code: "error", message: "Search is down" } } }
          : { body: { reports } },
    });
    const user = userEvent.setup();
    renderApp("/reports");
    await screen.findByRole("row", { name: "Churn" });
    await user.type(screen.getByRole("searchbox", { name: "Search reports" }), "churn");
    expect(await screen.findByText("Search is down")).toBeTruthy();
  });

  test("viewers see tags without controls", async () => {
    setup(viewer, [summary(1, { name: "Sales overview", tags: ["Finance"], permission: "view" })]);
    renderApp("/reports");
    const preview = await screen.findByRole("complementary", { name: "Preview" });
    await within(preview).findByText("Finance");
    expect(within(preview).queryByRole("combobox", { name: "New tag" })).toBeNull();
    expect(within(preview).queryByRole("button", { name: /Remove tag/ })).toBeNull();
  });

  test("commands filter by favourites and tag, search, star and tag", async () => {
    const calls = setup(editor, reports, {
      [`PUT /api/reports/${id(3)}/favourite`]: { status: 204 },
      [`PUT /api/reports/${id(3)}/tags`]: {
        body: {
          report: {
            ...summary(3, { tags: ["Ops"] }),
            definition: { filters: [], layout: { mode: "free", snap: true }, blocks: [] },
            modelVersion: 1,
          },
        },
      },
    });
    renderApp("/reports");
    await screen.findByRole("row", { name: "Churn" });
    const fav = await browserCommands.facade.invoke("workspace.filterList", { favourites: true });
    expect(fav).toMatchObject({ ok: true, value: { favourites: true } });
    const state = await browserCommands.facade.invoke("workspace.listState", {});
    expect(state).toMatchObject({ ok: true, value: { ids: [id(1)] } });
    await browserCommands.facade.invoke("workspace.filterList", { favourites: false, tag: "ops" });
    expect(await browserCommands.facade.invoke("workspace.listState", {})).toMatchObject({
      value: { ids: [id(2)], filters: { tag: "ops" } },
    });
    await browserCommands.facade.invoke("workspace.filterList", { tag: "", query: "churn" });
    // The search's rows, not the list from before it.
    expect(await browserCommands.facade.invoke("workspace.listState", {})).toMatchObject({
      value: { ids: [id(2)] },
    });
    expect(
      await browserCommands.facade.invoke("reports.setFavourite", {
        reportId: id(3),
        favourite: true,
      }),
    ).toMatchObject({ ok: true, value: { reportId: id(3), favourite: true } });
    expect(
      await browserCommands.facade.invoke("reports.setTags", {
        reportId: id(3),
        tags: ["Ops", "ops"],
      }),
    ).toMatchObject({ ok: true, value: { tags: ["Ops"] } });
    expect(calls.find((c) => c.path.endsWith("/tags"))?.body).toEqual({ tags: ["Ops"] });
  });

  test("commands surface the API's refusal and a failed search", async () => {
    setup(editor, reports, {
      "GET /api/reports": ({ search }) =>
        search?.includes("q=")
          ? { status: 500, body: { error: { code: "error", message: "Search is down" } } }
          : { body: { reports } },
      [`PUT /api/reports/${id(1)}/tags`]: () => ({
        status: 403,
        body: { error: { code: "forbidden", message: "You can only view this report" } },
      }),
    });
    renderApp("/reports");
    await screen.findByRole("row", { name: "Churn" });
    expect(
      await browserCommands.facade.invoke("reports.setTags", { reportId: id(1), tags: ["X"] }),
    ).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(
      await browserCommands.facade.invoke("workspace.filterList", { query: "churn" }),
    ).toMatchObject({ ok: false, error: { code: "list_failed" } });
  });

  test("other lists refuse the new filters", async () => {
    setup(admin, reports);
    renderApp("/runs");
    await screen.findByRole("heading", { name: "Runs" });
    expect(
      await browserCommands.facade.invoke("workspace.filterList", { tag: "Finance" }),
    ).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
  });
});

describe("File › Home favourites", () => {
  test("lists favourites by name, opening them; hints when there are none", async () => {
    setup(viewer, [
      summary(1, { name: "Zebra", favourite: true }),
      summary(2, { name: "Apple", favourite: true }),
      summary(3, { name: "Not starred" }),
    ]);
    const user = userEvent.setup();
    renderApp("/");
    const panel = await screen.findByRole("region", { name: "Favourites" });
    await waitFor(() =>
      expect(
        within(panel)
          .getAllByRole("button")
          .map((b) => b.textContent),
      ).toEqual([expect.stringContaining("Apple"), expect.stringContaining("Zebra")]),
    );
    await user.click(within(panel).getByRole("button", { name: /Apple/ }));
    expect(await screen.findByRole("tab", { name: /Apple/ })).toBeTruthy();
  });

  test("shows eight favourites and links to the rest", async () => {
    setup(
      viewer,
      Array.from({ length: 9 }, (_, i) => summary(i, { name: `Fav ${i}`, favourite: true })),
    );
    renderApp("/");
    const panel = await screen.findByRole("region", { name: "Favourites" });
    await waitFor(() => expect(within(panel).getAllByRole("button")).toHaveLength(8));
    expect(
      within(panel)
        .getByRole("link", { name: /All favourites/ })
        .getAttribute("href"),
    ).toBe("/reports?favourites=1");
  });

  test("hint when there are no favourites", async () => {
    setup(viewer, [summary(1)]);
    renderApp("/");
    const panel = await screen.findByRole("region", { name: "Favourites" });
    expect(await within(panel).findByText(/Star a report/)).toBeTruthy();
  });
});
