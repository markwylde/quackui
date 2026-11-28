import { describe, expect, test } from "bun:test";
import {
  datesLabel,
  isValidTimeZone,
  parsePeriod,
  periodLabel,
  resolvePeriod,
  resolvePeriodOn,
  todayIn,
} from "../src/periods.ts";

const on = (token: string, today: string) => {
  const p = parsePeriod(token);
  if (!p) throw new Error(`not a period: ${token}`);
  const d = resolvePeriodOn(p, today);
  return `${d.start}..${d.end}`;
};

describe("period tokens", () => {
  test("parse every form and refuse anything else", () => {
    for (const ok of [
      "today",
      "yesterday",
      "this:week",
      "previous:quarter",
      "todate:year",
      "last:1:day",
      "last:1000:year",
      "range:2026-01-01:2026-03-31",
      "range:2026-01-01:2026-01-01",
    ])
      expect(parsePeriod(ok)).not.toBeNull();
    for (const bad of [
      "",
      "Today",
      "this:day",
      "this:month:1",
      "last:0:day",
      "last:1001:day",
      "last:01:day",
      "last:-1:day",
      "last:1.5:day",
      "last:3:fortnight",
      "todate:day",
      "range:2026-03-31:2026-01-01",
      "range:2026-02-30:2026-03-01",
      "2026-01-01",
      7,
      null,
    ])
      expect(parsePeriod(bad)).toBeNull();
  });

  test("labels", () => {
    expect(periodLabel("last:30:day")).toBe("Last 30 days");
    expect(periodLabel("last:1:month")).toBe("Last 1 month");
    expect(periodLabel("todate:quarter")).toBe("Quarter to date");
    expect(periodLabel("previous:year")).toBe("Previous year");
    expect(periodLabel("range:2026-01-01:2026-03-31")).toBe("2026-01-01 to 2026-03-31");
    expect(datesLabel({ start: "2026-11-28", end: "2026-11-28" }, "UTC")).toBe("2026-11-28 (UTC)");
  });
});

describe("resolution", () => {
  test.each([
    // [token, today, expected]
    ["today", "2026-11-28", "2026-11-28..2026-11-28"],
    ["yesterday", "2026-03-01", "2026-02-28..2026-02-28"],
    ["yesterday", "2024-03-01", "2024-02-29..2024-02-29"],
    ["yesterday", "2026-01-01", "2025-12-31..2025-12-31"],
    ["this:month", "2026-03-15", "2026-03-01..2026-03-31"],
    ["previous:month", "2026-03-15", "2026-02-01..2026-02-28"],
    ["previous:month", "2024-03-15", "2024-02-01..2024-02-29"],
    ["previous:month", "2026-01-10", "2025-12-01..2025-12-31"],
    ["this:week", "2026-11-28", "2026-11-23..2026-11-29"],
    ["this:week", "2026-11-23", "2026-11-23..2026-11-29"],
    ["previous:week", "2026-01-01", "2025-12-22..2025-12-28"],
    ["todate:week", "2026-11-29", "2026-11-23..2026-11-29"],
    ["todate:week", "2026-11-23", "2026-11-23..2026-11-23"],
    ["this:quarter", "2026-11-28", "2026-10-01..2026-12-31"],
    ["previous:quarter", "2026-02-10", "2025-10-01..2025-12-31"],
    ["todate:quarter", "2026-05-02", "2026-04-01..2026-05-02"],
    ["this:year", "2026-11-28", "2026-01-01..2026-12-31"],
    ["previous:year", "2024-06-01", "2023-01-01..2023-12-31"],
    ["todate:month", "2026-11-28", "2026-11-01..2026-11-28"],
    ["todate:year", "2026-01-01", "2026-01-01..2026-01-01"],
    ["last:7:day", "2026-11-28", "2026-11-22..2026-11-28"],
    ["last:1:day", "2026-11-28", "2026-11-28..2026-11-28"],
    ["last:30:day", "2024-03-01", "2024-02-01..2024-03-01"],
    ["last:3:month", "2026-11-28", "2026-08-01..2026-10-31"],
    ["last:2:month", "2026-01-15", "2025-11-01..2025-12-31"],
    ["last:2:week", "2026-11-28", "2026-11-09..2026-11-22"],
    ["last:4:quarter", "2026-11-28", "2025-10-01..2026-09-30"],
    ["last:2:year", "2026-11-28", "2024-01-01..2025-12-31"],
    ["range:2026-01-01:2026-03-31", "2030-01-01", "2026-01-01..2026-03-31"],
  ])("%s on %s", (token, today, expected) => {
    expect(on(token, today)).toBe(expected);
  });

  test("the zone decides today", () => {
    const at = new Date("2026-11-28T20:00:00Z");
    expect(todayIn(at, "UTC")).toBe("2026-11-28");
    expect(todayIn(at, "Australia/Sydney")).toBe("2026-11-29");
    expect(todayIn(new Date("2026-11-28T03:00:00Z"), "America/New_York")).toBe("2026-11-27");
    expect(resolvePeriod("today", at, "Australia/Sydney")).toEqual({
      start: "2026-11-29",
      end: "2026-11-29",
    });
    expect(resolvePeriod("nope", at)).toBeNull();
  });

  test("DST changes don't move dates", () => {
    // Europe/London springs forward at 01:00 UTC on 2026-03-29 and falls back on 2026-10-25.
    expect(todayIn(new Date("2026-03-29T00:30:00Z"), "Europe/London")).toBe("2026-03-29");
    expect(todayIn(new Date("2026-03-28T23:30:00Z"), "Europe/London")).toBe("2026-03-28");
    expect(todayIn(new Date("2026-10-25T23:30:00Z"), "Europe/London")).toBe("2026-10-25");
    expect(resolvePeriod("last:7:day", new Date("2026-03-30T12:00:00Z"), "Europe/London")).toEqual({
      start: "2026-03-24",
      end: "2026-03-30",
    });
  });

  test("time zones are validated", () => {
    expect(isValidTimeZone("Europe/London")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
  });
});
