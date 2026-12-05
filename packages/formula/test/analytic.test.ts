import { describe, expect, test } from "bun:test";
import { analyticUses, FUNCTION_NAMES } from "../src/index.ts";
import { analyse, calc } from "./fixture.ts";

const ok = (r: ReturnType<typeof analyse>) => {
  if (!r.ok) throw new Error(`expected ok, got ${r.error.message}`);
  return r.analysis;
};
const err = (r: ReturnType<typeof analyse>) => {
  if (r.ok) throw new Error("expected an error");
  return r.error;
};

describe("analytic functions", () => {
  test("are offered by the editor", () => {
    for (const fn of ["running_total", "rank", "percent_of_total", "previous", "year_ago"])
      expect(FUNCTION_NAMES).toContain(fn);
  });

  test("accepted forms are number measures", () => {
    for (const f of [
      "running_total([m:net], [d:day])",
      "rank([m:qty])",
      "rank([m:qty], [d:brand])",
      "percent_of_total([m:net])",
      "percent_of_total([m:net] - [m:margin], [d:country])",
      "previous([m:qty], [d:day])",
      "year_ago([m:net], [d:day])",
      "year_ago([m:net], [d:price])",
      "[m:net] / year_ago([m:net], [d:day]) - 1",
      "rank(sum([d:price]))",
    ]) {
      const a = ok(analyse(f, "measure"));
      expect(a.kind).toBe("number");
      expect(a.analytic).toBe(true);
    }
    expect(ok(analyse("[m:net]", "measure")).analytic).toBe(false);
  });

  test("lists the functions and their dimensions", () => {
    const a = ok(analyse("[m:net] / year_ago([m:net], [d:day]) + rank([m:qty])", "measure"));
    expect(analyticUses(a.expr)).toEqual([
      { fn: "year_ago", dim: "d:day" },
      { fn: "rank", dim: null },
    ]);
  });

  test("a dimension calculation as the dimension", () => {
    const month = calc("rc:month", "dimension", 'date_trunc("month", [d:day])', "Month");
    const a = ok(analyse("running_total([m:net], [rc:month])", "measure", [month]));
    expect(analyticUses(a.expr)).toEqual([{ fn: "running_total", dim: "rc:month" }]);
    expect(a.dependsOn.has("rc:month")).toBe(true);
  });

  test("the second argument must be a dimension", () => {
    const e = err(analyse("running_total([m:net], [m:qty])", "measure"));
    expect(e.message).toContain("second argument must be a dimension");
    expect(e.message).toContain("[Quantity] is a measure");
    expect(e.start).toBe(23);
    const m = calc("rc:ratio", "measure", "[m:margin] / [m:net]", "Ratio");
    expect(err(analyse("previous([m:net], [rc:ratio])", "measure", [m])).message).toContain(
      "is a measure calculation",
    );
    expect(err(analyse("previous([m:net], year([d:day]))", "measure")).message).toContain(
      "must be a dimension",
    );
  });

  test("argument counts", () => {
    expect(err(analyse("running_total([m:net])", "measure")).message).toContain(
      "takes a value and a dimension",
    );
    expect(err(analyse("rank([m:net], [d:day], [d:brand])", "measure")).message).toContain(
      "optional dimension",
    );
  });

  test("the value must be a number measure expression", () => {
    expect(err(analyse("rank(max([d:brand]))", "measure")).message).toContain(
      "takes a number, not text",
    );
    expect(err(analyse("rank([d:price])", "measure")).message).toContain("is a dimension");
  });

  test("can't be nested", () => {
    expect(err(analyse("rank(running_total([m:net], [d:day]))", "measure")).code).toBe(
      "nested_analytic",
    );
    const cum = calc("rc:cum", "measure", "running_total([m:net], [d:day])", "Cumulative");
    const e = err(analyse("rank([rc:cum])", "measure", [cum]));
    expect(e.code).toBe("nested_analytic");
    expect(e.message).toContain("[Cumulative]");
    // Referencing one outside another analytic function is fine.
    expect(ok(analyse("[rc:cum] / [m:net]", "measure", [cum])).analytic).toBe(true);
  });

  test("year_ago needs a date or number dimension", () => {
    const e = err(analyse("year_ago([m:net], [d:brand])", "measure"));
    expect(e.message).toBe("year_ago() needs a date or number dimension; [Brand] is text");
  });

  test("belong in measures", () => {
    const e = err(analyse("rank([m:net])", "dimension"));
    expect(e.code).toBe("role");
    expect(e.message).toContain("only in measure calculations");
  });
});
