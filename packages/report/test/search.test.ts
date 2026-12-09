import { describe, expect, test } from "bun:test";
import { markdownText, reportSearchPlaces, searchReport, snippet } from "../src/search.ts";

const definition = {
  tabs: [{ id: "t1", name: "Overview" }],
  filters: [{ id: "f1", field: "d:year", prompt: { label: "Pick a year", required: false } }],
  calculations: [{ id: "c1", label: "Margin share", formula: "[a]" }],
  blocks: [
    { id: "b1", type: "chart", title: "Margin trend by month", tab: "t1" },
    { id: "b2", type: "text", markdown: "**Churn** see [notes](https://example.com/x)" },
    { id: "b3", type: "image", alt: "Company logo", decorative: false },
    { id: "b4", type: "image", alt: "Swirl", decorative: true },
    {
      id: "b5",
      type: "table",
      columns: ["orders.net_amount", { field: "d:brand", label: "Brand name" }, { field: "m:qty" }],
    },
  ],
};
const report = (over: Partial<Parameters<typeof searchReport>[1]> = {}) => ({
  name: "Sales overview",
  description: "Monthly numbers for the board",
  tags: ["Finance", "Weekly"],
  definition,
  ...over,
});

describe("reportSearchPlaces", () => {
  test("collects displayed text in precedence order", () => {
    expect(reportSearchPlaces(definition)).toEqual([
      { in: "tab", text: "Overview" },
      { in: "title", text: "Margin trend by month" },
      { in: "text", text: "Churn see notes" },
      { in: "image", text: "Company logo" },
      { in: "column", text: "Brand name" },
      { in: "prompt", text: "Pick a year" },
      { in: "calculation", text: "Margin share" },
    ]);
  });

  test("tolerates malformed definitions", () => {
    expect(reportSearchPlaces(null)).toEqual([]);
    expect(reportSearchPlaces("x")).toEqual([]);
    expect(reportSearchPlaces({ blocks: "no", tabs: [null, 3, { name: 5 }] })).toEqual([]);
  });
});

describe("markdownText", () => {
  test("drops markup and link addresses", () => {
    expect(markdownText("# Head\n\n- one\n- `two`\n\n[a](https://x.y) b")).toBe("Head one two a b");
  });
});

describe("searchReport", () => {
  test("name match when the name holds every word", () => {
    expect(searchReport("SALES", report())).toEqual({ in: "name", text: "Sales overview" });
  });

  test("blank query is no search", () => {
    expect(searchReport("   ", report())).toBeNull();
  });

  test("each place can match", () => {
    expect(searchReport("board", report())?.in).toBe("description");
    expect(searchReport("weekly", report())).toEqual({ in: "tag", text: "Weekly" });
    expect(searchReport("overview tab", report({ name: "X" }))).toBeNull();
    expect(searchReport("overview", report({ name: "X" }))?.in).toBe("tab");
    expect(searchReport("margin trend", report())).toEqual({
      in: "title",
      text: "Margin trend by month",
    });
    expect(searchReport("churn", report())?.in).toBe("text");
    expect(searchReport("logo", report())?.in).toBe("image");
    expect(searchReport("brand", report())?.in).toBe("column");
    expect(searchReport("pick", report())?.in).toBe("prompt");
    expect(searchReport("share", report())?.in).toBe("calculation");
  });

  test("words may match in different places", () => {
    expect(searchReport("finance churn", report())).toEqual({
      in: "tag",
      text: "Finance",
    });
  });

  test("a name word plus content reports the content", () => {
    expect(searchReport("sales churn", report())).toEqual({ in: "text", text: "Churn see notes" });
  });

  test("words are matched per place, not across a joined string", () => {
    expect(searchReport("weeklyoverview", report())).toBeNull();
  });

  test("ignores link addresses, field ids and decorative images", () => {
    expect(searchReport("https", report())).toBeNull();
    expect(searchReport("net_amount", report())).toBeNull();
    expect(searchReport("swirl", report())).toBeNull();
  });

  test("no match when a word is missing everywhere", () => {
    expect(searchReport("sales zebra", report())).toBeNull();
  });
});

describe("snippet", () => {
  test("short text is kept", () => {
    expect(snippet("short", "s")).toBe("short");
  });

  test("text whose lower case is longer still shows the word", () => {
    const text = `${"İ".repeat(60)} needle ${"b".repeat(60)}`;
    expect(snippet(text, "needle")).toContain("needle");
  });

  test("a word longer than the snippet starts it", () => {
    const word = "w".repeat(100);
    expect(snippet(`${"a ".repeat(60)}${word} end`, word).replace("…", "")).toStartWith("www");
  });

  test("long text is cut around the word", () => {
    const text = `${"a ".repeat(100)}needle${" b".repeat(100)}`;
    const s = snippet(text, "needle");
    expect(s).toContain("needle");
    expect(s.startsWith("…")).toBe(true);
    expect(s.endsWith("…")).toBe(true);
    expect(s.length).toBeLessThanOrEqual(84);
  });
});
