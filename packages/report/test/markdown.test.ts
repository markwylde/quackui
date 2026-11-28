import { describe, expect, test } from "bun:test";
import { type Inline, parseInline, parseMarkdown, safeHref } from "../src/index.ts";

const text = (nodes: Inline[]): string =>
  nodes
    .map((n) =>
      n.t === "text" || n.t === "code" ? n.text : n.t === "break" ? "\n" : text(n.children),
    )
    .join("");
const links = (nodes: Inline[]): string[] =>
  nodes.flatMap((n) =>
    n.t === "link" ? [n.href, ...links(n.children)] : "children" in n ? links(n.children) : [],
  );

describe("formatting", () => {
  test("headings, paragraphs and lists", () => {
    expect(parseMarkdown("# Title ##\nOne\ntwo\n\n- a\n- b\n  more\n\n3. x\n4) y")).toMatchObject([
      { t: "heading", level: 1, children: [{ t: "text", text: "Title" }] },
      {
        t: "paragraph",
        children: [{ t: "text", text: "One" }, { t: "break" }, { t: "text", text: "two" }],
      },
      {
        t: "list",
        ordered: false,
        items: [[{ text: "a" }], [{ text: "b" }, {}, { text: "more" }]],
      },
      { t: "list", ordered: true, start: 3, items: [[{ text: "x" }], [{ text: "y" }]] },
    ]);
    expect(parseMarkdown("#nope")).toMatchObject([{ t: "paragraph" }]);
    expect(parseMarkdown("- a\n1. b")).toMatchObject([{ ordered: false }, { ordered: true }]);
  });

  test("bold, italic, code and links nest", () => {
    expect(parseInline("a **b *c* d** `x*y*` [l **m**](https://e.test/a_(b))")).toEqual([
      { t: "text", text: "a " },
      {
        t: "strong",
        children: [
          { t: "text", text: "b " },
          { t: "em", children: [{ t: "text", text: "c" }] },
          { t: "text", text: " d" },
        ],
      },
      { t: "text", text: " " },
      { t: "code", text: "x*y*" },
      { t: "text", text: " " },
      {
        t: "link",
        href: "https://e.test/a_(b)",
        children: [
          { t: "text", text: "l " },
          { t: "strong", children: [{ t: "text", text: "m" }] },
        ],
      },
    ]);
  });

  test("unmatched and escaped marks, and underscores in words, are literal", () => {
    for (const s of ["2 * 3 * 4", "snake_case_name", "**open", "`open", "[a](", "a*"])
      expect(parseInline(s)).toEqual([{ t: "text", text: s }]);
    expect(parseInline("\\*x\\*")).toEqual([{ t: "text", text: "*x*" }]);
  });
});

describe("safety", () => {
  test("HTML is literal text", () => {
    const html = "<img src=x onerror=alert(1)><script>alert(1)</script>&amp;";
    expect(parseMarkdown(html)).toEqual([
      { t: "paragraph", children: [{ t: "text", text: html }] },
    ]);
  });

  test("only http, https and mailto links are links", () => {
    for (const ok of ["http://a.test", "HTTPS://a.test/x?y#z", "mailto:a@b.test"])
      expect(safeHref(ok)).toBe(ok);
    for (const bad of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "java\tscript:alert(1)",
      "\u0001javascript:alert(1)",
      "data:text/html,x",
      "vbscript:x",
      "file:///etc/passwd",
      "//evil.test",
      "/relative",
      "https:evil",
      "http://",
      "https:\\\\evil.test",
      "",
    ])
      expect(safeHref(bad), bad).toBeNull();
  });

  test("an unsafe link shows as its source text", () => {
    const s = "[go](javascript:alert(1))";
    expect(parseInline(s)).toEqual([{ t: "text", text: s }]);
  });

  test("images and embeds never become nodes", () => {
    const s = "![x](https://a.test/p.png)";
    expect(parseInline(s)).toEqual([{ t: "text", text: s }]);
    expect(links(parseInline("[![x](https://a.test/p.png)](https://b.test)"))).toEqual([
      "https://b.test",
    ]);
  });

  test("a link inside a link stays text, and nesting is bounded", () => {
    expect(links(parseInline("[a [b](https://b.test)](https://a.test)"))).toHaveLength(1);
    const deep = `${"*a ".repeat(400)}x${" a*".repeat(400)}`;
    expect(text(parseInline(deep)).length).toBeGreaterThan(400);
    expect(() => parseMarkdown("[".repeat(5000))).not.toThrow();
  });

  test("5,000 hostile characters parse quickly", () => {
    const started = performance.now();
    for (const s of ["*", "**a", "_a", "[", "![", "`", "[a](", "*a_b**c"])
      parseMarkdown(s.repeat(Math.floor(5000 / s.length)));
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
