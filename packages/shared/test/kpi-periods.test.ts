import { describe, expect, test } from "bun:test";
import {
  parsePeriod,
  parseQueryPeriod,
  periodLabel,
  resolveQueryPeriod,
  resolveQueryPeriodOn,
  shiftedToken,
} from "../src/periods.ts";
import { BlockSchema, writeFeaturesUsed } from "../src/reports.ts";

const on = (token: string, today: string) => {
  const p = parseQueryPeriod(token);
  if (!p) throw new Error(`not a query period: ${token}`);
  const d = resolveQueryPeriodOn(p, today);
  return `${d.start}..${d.end}`;
};

describe("derived period tokens (kpi-tiles D3)", () => {
  test("only the engine parser accepts them", () => {
    for (const t of [
      "prior:this:month",
      "yearago:todate:quarter",
      "prior:range:2026-03-01:2026-03-10",
    ]) {
      expect(parseQueryPeriod(t)).not.toBeNull();
      expect(parsePeriod(t)).toBeNull();
    }
    for (const bad of ["prior:prior:this:month", "prior:", "yearago:nope", "later:this:month"])
      expect(parseQueryPeriod(bad)).toBeNull();
    expect(parseQueryPeriod("this:month")).toEqual({ kind: "this", unit: "month" });
    expect(shiftedToken("this:month", "prior")).toBe("prior:this:month");
  });

  test("the period before", () => {
    expect(on("prior:this:month", "2026-03-15")).toBe("2026-02-01..2026-02-28");
    expect(on("prior:todate:month", "2026-03-31")).toBe("2026-02-01..2026-02-28");
    expect(on("prior:todate:month", "2026-03-15")).toBe("2026-02-01..2026-02-15");
    expect(on("prior:todate:quarter", "2026-05-31")).toBe("2026-01-01..2026-02-28");
    expect(on("prior:previous:month", "2026-03-15")).toBe("2026-01-01..2026-01-31");
    expect(on("prior:last:7:day", "2026-03-15")).toBe("2026-03-02..2026-03-08");
    expect(on("prior:last:3:month", "2026-03-15")).toBe("2025-09-01..2025-11-30");
    expect(on("prior:this:week", "2026-03-18")).toBe("2026-03-09..2026-03-15");
    expect(on("prior:today", "2026-03-01")).toBe("2026-02-28..2026-02-28");
    expect(on("prior:yesterday", "2026-03-01")).toBe("2026-02-27..2026-02-27");
    expect(on("prior:this:year", "2026-03-01")).toBe("2025-01-01..2025-12-31");
    expect(on("prior:range:2026-03-01:2026-03-10", "2026-12-01")).toBe("2026-02-19..2026-02-28");
  });

  test("the same period a year earlier", () => {
    expect(on("yearago:todate:quarter", "2026-05-10")).toBe("2025-04-01..2025-05-10");
    expect(on("yearago:today", "2028-02-29")).toBe("2027-02-28..2027-02-28");
    expect(on("yearago:this:month", "2026-03-15")).toBe("2025-03-01..2025-03-31");
    // Weeks stay Monday to Sunday: 52 weeks back.
    expect(on("yearago:this:week", "2026-03-18")).toBe("2025-03-17..2025-03-23");
    expect(on("yearago:range:2028-02-01:2028-02-29", "2026-01-01")).toBe("2027-02-01..2027-02-28");
  });

  test("resolve at an instant in a zone, and label", () => {
    expect(
      resolveQueryPeriod("prior:this:month", new Date("2026-03-31T23:30:00Z"), "Europe/Berlin"),
    ).toEqual({ start: "2026-03-01", end: "2026-03-31" });
    expect(periodLabel("prior:this:month")).toBe("This month, period before");
    expect(periodLabel("yearago:todate:year")).toBe("Year to date, a year earlier");
  });
});

describe("KPI blocks", () => {
  const base = { id: "k", tabId: "t", layout: { x: 0, y: 0, w: 280, h: 160 }, type: "kpi" };

  test("defaults and settings", () => {
    expect(BlockSchema.parse(base)).toMatchObject({
      type: "kpi",
      measure: null,
      filters: [],
      sort: [],
    });
    const full = BlockSchema.parse({
      ...base,
      measure: "m:rev",
      target: { kind: "measure", field: "m:budget" },
      comparison: { field: "d:date", period: "todate:month", against: "year" },
      better: "lower",
      conditional: { rules: [{ id: "r", op: "lt", values: [0], tone: "negative", bold: true }] },
    });
    expect(full).toMatchObject({ comparison: { against: "year" }, better: "lower" });
  });

  test("refusals", () => {
    const bad = [
      { comparison: { field: "d:date", period: "prior:this:month", against: "period" } },
      { comparison: { field: "d:date", against: "week" } },
      { target: { kind: "value", value: Number.POSITIVE_INFINITY } },
      { target: { kind: "value", value: 1, field: "m:x" } },
      { conditional: { rules: [], scale: { scheme: "blue" } } },
      { conditional: { rules: [{ id: "r", op: "lt", values: [0], tone: "negative" }] } },
    ];
    for (const b of bad) expect(BlockSchema.safeParse({ ...base, ...b }).success).toBe(false);
  });

  test("need the kpiTiles write feature", () => {
    expect(writeFeaturesUsed({ tabs: [], blocks: [{ ...base }] })).toContain("kpiTiles");
    expect(writeFeaturesUsed({ tabs: [], blocks: [{ type: "table" }] })).not.toContain("kpiTiles");
  });
});
