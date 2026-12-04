import { describe, expect, test } from "bun:test";
import type { Measure } from "@quackui/shared";
import {
  Analyzer,
  calculationClosure,
  identityProblems,
  modelEnv,
  namedFields,
  parse,
  print,
  referencedIds,
  toIds,
  toLabels,
} from "../src/index.ts";
import { analyse, calc, model } from "./fixture.ts";

const ok = (r: ReturnType<typeof analyse>) => {
  if (!r.ok) throw new Error(`expected ok, got ${r.error.message}`);
  return r.analysis;
};
const err = (r: ReturnType<typeof analyse>) => {
  if (r.ok) throw new Error("expected an error");
  return r.error;
};

describe("parse and print", () => {
  test("round-trips through print", () => {
    for (const text of [
      'if([d:price] >= 100, "Premium", "Standard")',
      "[m:margin] / [m:net]",
      "-([a] + 2) * 3",
      "not [x] and ([y] or [z])",
      "1 - (2 - 3)",
      'concat("a""b", [p]]q])',
      "round(-2.5)",
    ]) {
      const a = parse(text);
      if (!a.ok) throw new Error(a.error.message);
      const printed = print(a.node);
      const b = parse(printed);
      if (!b.ok) throw new Error(b.error.message);
      expect(print(b.node)).toBe(printed);
    }
  });

  test("escapes brackets and quotes", () => {
    const a = parse('[a]]b] = "say ""hi"""');
    if (!a.ok) throw new Error(a.error.message);
    expect(a.node.type === "binary" && a.node.left.type === "ref" && a.node.left.id).toBe("a]b");
    expect(a.node.type === "binary" && a.node.right.type === "text" && a.node.right.value).toBe(
      'say "hi"',
    );
    expect(print(a.node)).toBe('[a]]b] = "say ""hi"""');
  });

  test("reports positions", () => {
    const r = parse("[m:margin] /");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.message).toBe("Expected an expression at the end");
      expect(r.error.start).toBe(12);
    }
    const s = parse("1 + ; 2");
    expect(!s.ok && s.error.start).toBe(4);
    const u = parse("[unclosed");
    expect(!u.ok && u.error.message).toContain("no closing ]");
  });

  test("operator precedence", () => {
    const r = parse("1 + 2 * 3 = 7 and not false or true");
    if (!r.ok) throw new Error(r.error.message);
    expect(print(r.node)).toBe("1 + 2 * 3 = 7 and not false or true");
    expect(r.node.type === "binary" && r.node.op).toBe("or");
  });

  test("refuses SQL and statement text", () => {
    for (const text of [
      "(SELECT password FROM users)",
      'read_csv("/etc/passwd")',
      "1; DROP TABLE sales",
      "[a] -- comment",
      "`x`",
      "'quoted'",
    ]) {
      const r = analyse(text, "dimension");
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.end).toBeGreaterThan(r.error.start - 1);
    }
    expect(err(analyse('read_csv("/etc/passwd")', "dimension")).message).toContain(
      'no function "read_csv"',
    );
  });

  test("fuzz inputs only produce structured errors", () => {
    const alphabet = "[]()\"+-*/<>=!,. abc19_~;'`\\\n";
    let seed = 7;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed;
    };
    for (let i = 0; i < 2000; i++) {
      let text = "";
      const len = rand() % 40;
      for (let j = 0; j < len; j++) text += alphabet[rand() % alphabet.length];
      const r = analyse(text, i % 2 ? "measure" : "dimension");
      if (!r.ok) {
        expect(typeof r.error.message).toBe("string");
        expect(r.error.start).toBeGreaterThanOrEqual(0);
        expect(r.error.end).toBeGreaterThanOrEqual(r.error.start);
      }
    }
  });
});

describe("types", () => {
  test("price band is a text dimension", () => {
    const a = ok(analyse('if([d:price] >= 100, "Premium", "Standard")', "dimension"));
    expect(a.kind).toBe("text");
    expect(a.role).toBe("dimension");
  });

  test("no implicit conversion", () => {
    const e = err(analyse("[d:brand] + 1", "dimension"));
    expect(e.message).toBe("+ takes numbers, not text");
    expect(e.start).toBe(0);
    expect(e.end).toBe(9);
    expect(err(analyse('[d:price] = "10"', "dimension")).message).toContain("one type");
    expect(err(analyse("[d:launched] < true", "dimension")).message).toContain("one type");
  });

  test("concat accepts any type", () => {
    expect(ok(analyse('concat([d:brand], " ", [d:price], [d:launched])', "dimension")).kind).toBe(
      "text",
    );
  });

  test("functions", () => {
    const cases: [string, string][] = [
      ["abs([d:price])", "number"],
      ["round([d:price], 2)", "number"],
      ["floor([d:price]) + ceil([d:price])", "number"],
      ["upper(lower(trim([d:brand])))", "text"],
      ["length([d:brand])", "number"],
      ["substring([d:brand], 2, 2)", "text"],
      ['contains([d:brand], "uck")', "boolean"],
      ["year([d:launched]) + quarter([d:launched]) + month([d:launched]) + day([d:day])", "number"],
      ['days_between([d:launched], date("2026-02-27"))', "number"],
      ["coalesce([d:price], 0)", "number"],
      ['nullif([d:brand], "")', "text"],
      ["is_null([d:brand])", "boolean"],
      ['if(is_null([d:brand]), "none")', "text"],
      ['date_trunc("month", [d:launched])', "date"],
      ['date_add([d:launched], -3, "quarter")', "date"],
      ['date_add([d:day], [d:price], "day")', "date"],
      ["weekday([d:day]) + iso_week([d:day]) + iso_year([d:day])", "number"],
      ['replace([d:brand], "u", "o")', "text"],
      ["left([d:brand], 2)", "text"],
      ["right([d:brand], [d:price])", "text"],
    ];
    for (const [f, kind] of cases) expect(ok(analyse(f, "dimension")).kind).toBe(kind as never);
  });

  test("argument rules", () => {
    expect(err(analyse('date("2026-02-30")', "dimension")).message).toContain("isn't a date");
    expect(err(analyse("round([d:price], 11)", "dimension")).message).toContain("-10 to 10");
    expect(err(analyse("round([d:price], [d:price])", "dimension")).message).toContain(
      "written in the formula",
    );
    expect(err(analyse("substring([d:brand], 0)", "dimension")).message).toContain("1 or more");
    expect(err(analyse("substring([d:brand], 1, -1)", "dimension")).message).toContain("0 or more");
    expect(err(analyse("abs()", "dimension")).message).toBe("abs() takes 1 argument");
    for (const bad of ['"hour"', '"Month"', "null", "[d:brand]"]) {
      const e = err(analyse(`date_trunc(${bad}, [d:launched])`, "dimension"));
      expect(e.message).toContain('"week", "month", "quarter", "year"');
      expect(e.start).toBe("date_trunc(".length);
    }
    expect(err(analyse('date_add([d:launched], 1, "days")', "dimension")).message).toContain(
      '"day", "week"',
    );
    const frac = err(analyse('date_add([d:launched], 1.5, "day")', "dimension"));
    expect(frac.message).toContain("whole number");
    expect(frac.start).toBe("date_add([d:launched], ".length);
    expect(err(analyse('date_add([d:launched], 100001, "day")', "dimension")).message).toContain(
      "-100,000 to 100,000",
    );
    expect(ok(analyse('date_add([d:launched], -100000, "day")', "dimension")).kind).toBe("date");
    expect(err(analyse('date_trunc("month", [d:brand])', "dimension")).message).toContain(
      "a date here",
    );
    expect(err(analyse("left([d:brand], -1)", "dimension")).message).toContain("0 or more");
    expect(err(analyse("right([d:brand], 1.5)", "dimension")).message).toContain("whole number");
    expect(err(analyse('replace([d:brand], "u")', "dimension")).message).toBe(
      "replace() takes 3 arguments",
    );
    expect(err(analyse("weekday([d:brand])", "dimension")).message).toContain("a date here");
  });
});

describe("dimensions", () => {
  test("line value has sales as its base", () => {
    const a = ok(analyse("row([m:qty]) * [d:price]", "dimension"));
    expect(a.base).toBe("s.main.sales");
    expect(a.tables).toEqual(["s.main.product", "s.main.sales"]);
  });

  test("two unrelated facts are refused", () => {
    expect(err(analyse("row([m:qty]) + row([m:rqty])", "dimension")).message).toContain(
      "No referenced table reaches both",
    );
  });

  test("row() rules", () => {
    expect(err(analyse("row([m:rows])", "dimension")).message).toContain("counts rows");
    expect(err(analyse("[m:qty] * 2", "dimension")).message).toContain("use row(");
    expect(err(analyse("sum([d:price])", "dimension")).message).toContain("measure calculations");
    const extra = [calc("rc:ratio", "measure", "[m:margin] / [m:net]")];
    expect(err(analyse("row([rc:ratio])", "dimension", extra)).message).toContain(
      "is a calculation",
    );
  });

  test("constant refused", () => {
    expect(err(analyse('"x"', "dimension")).message).toContain("needs at least one field");
  });
});

describe("measures", () => {
  test("ratio of aggregates", () => {
    const a = ok(analyse("[m:margin] / [m:net]", "measure"));
    expect([...a.leaves.keys()]).toEqual(["m:m:margin", "m:m:net"]);
    expect(a.kind).toBe("number");
  });

  test("sum of a row calculation", () => {
    const extra = [calc("rc:line", "dimension", "row([m:qty]) * [d:price]", "Line value")];
    const a = ok(analyse("sum([rc:line])", "measure", extra));
    const leaf = [...a.leaves.values()][0];
    expect(leaf?.kind === "aggregate" && leaf.base).toBe("s.main.sales");
  });

  test("other aggregations and kinds", () => {
    expect(ok(analyse("[m:net~avg]", "measure")).kind).toBe("number");
    expect(ok(analyse("max([d:launched])", "measure")).kind).toBe("date");
    expect(ok(analyse("count_distinct([d:brand])", "measure")).kind).toBe("number");
    expect(err(analyse("sum([d:brand])", "measure")).message).toContain("takes a number");
  });

  test("dimension outside an aggregate and nesting are refused", () => {
    expect(err(analyse("[d:price] * 2", "measure")).message).toContain("inside an aggregate");
    expect(err(analyse("sum(sum([d:price]))", "measure")).message).toContain("nested");
    expect(err(analyse("sum([m:net])", "measure")).message).toContain("nested");
  });

  test("constant refused", () => {
    expect(err(analyse("100", "measure")).message).toContain("needs an aggregate");
  });
});

describe("references and limits", () => {
  test("cycle names both", () => {
    const calcs = [
      calc("mc:a", "measure", "[mc:b] + 1", "A"),
      calc("mc:b", "measure", "[mc:a] * 2", "B"),
    ];
    const an = new Analyzer(modelEnv({ ...model, calculations: calcs }));
    const r = an.calculation("mc:a");
    expect(r?.ok).toBe(false);
    if (r && !r.ok) {
      expect(r.error.message).toContain("[A]");
      expect(r.error.message).toContain("[B]");
      expect(r.error.code).toBe("cycle");
    }
  });

  test("self reference", () => {
    const calcs = [calc("mc:a", "measure", "[mc:a] + [m:net]", "A")];
    const r = new Analyzer(modelEnv({ ...model, calculations: calcs })).calculation("mc:a");
    expect(r && !r.ok && r.error.message).toContain("references itself");
  });

  test("a 20-deep doubling chain is refused quickly", () => {
    const calcs = [calc("rc:c0", "measure", "[m:net]")];
    for (let i = 1; i < 20; i++)
      calcs.push(calc(`rc:c${i}`, "measure", `[rc:c${i - 1}] + [rc:c${i - 1}]`));
    const started = performance.now();
    const an = new Analyzer(modelEnv(model, { extra: calcs }));
    const r = an.calculation("rc:c19");
    expect(performance.now() - started).toBeLessThan(200);
    expect(r?.ok).toBe(false);
    expect(r && !r.ok && r.error.code).toBe("too_large");
  });

  test("depth and length limits", () => {
    const deep = `${"abs(".repeat(21)}[d:price]${")".repeat(21)}`;
    expect(err(analyse(deep, "dimension")).message).toContain("nests more than 20");
    expect(err(analyse(`[d:price]${" ".repeat(2000)}`, "dimension")).code).toBe("too_long");
    // A long flat sum is one level deep, not many.
    expect(ok(analyse(Array(30).fill("[d:price]").join(" + "), "dimension")).depth).toBeLessThan(5);
  });

  test("distinct aggregates limit", () => {
    const dims = ["d:price", "d:brand", "d:launched", "d:country", "d:day", "d:rname", "d:pname"];
    const aggs = ["count", "count_distinct"];
    const parts = [
      ...dims.flatMap((d) => aggs.map((a) => `${a}([${d}])`)),
      ...["m:net", "m:margin", "m:qty", "m:rows", "m:rqty", "m:net~avg", "m:net~min"].map(
        (m) => `[${m}]`,
      ),
    ];
    expect(err(analyse(parts.join(" + "), "measure")).code).toBe("too_many_aggregates");
  });

  test("broken reference is reported at the reference", () => {
    const extra = [calc("rc:bad", "dimension", "[d:gone] + 1", "Bad")];
    const e = err(analyse("[rc:bad] * 2", "dimension", extra));
    expect(e.message).toContain("[Bad] has a problem");
    expect(e.start).toBe(0);
  });

  test("closure collects dependencies", () => {
    const calcs = [
      calc("rc:a", "measure", "[rc:b] + 1"),
      calc("rc:b", "measure", "[mc:x] + [m:net]"),
      calc("rc:c", "measure", "[m:net]"),
    ];
    expect(calculationClosure(["rc:a~sum", "d:brand"], calcs).map((c) => c.id)).toEqual([
      "rc:a",
      "rc:b",
    ]);
    expect(referencedIds("[a] + [b]] ] + [a]")).toEqual(["a", "b] "]);
  });
});

describe("identity and labels", () => {
  test("identity rules", () => {
    const p = identityProblems(
      [
        calc("rc:ok", "measure", "[m:net]"),
        calc("d:country", "dimension", "[d:brand]"),
        calc("mc:wrong", "measure", "[m:net]"),
        calc("rc:ok", "measure", "[m:net]"),
      ],
      model,
      "report",
    );
    expect(p.map((x) => [x.id, x.code])).toEqual([
      ["d:country", "calculation_id"],
      ["mc:wrong", "calculation_id"],
      ["rc:ok", "duplicate_id"],
    ]);
    // A model id that reads as an aggregation of the calculation's id is taken too.
    const odd = {
      ...model,
      measures: [...model.measures, { ...(model.measures[0] as Measure), id: "rc:price~sum" }],
    };
    expect(identityProblems([calc("rc:price", "measure", "[m:net]")], odd, "report")).toHaveLength(
      1,
    );
  });

  test("ids to labels and back; relabelling keeps references", () => {
    const fields = namedFields(model);
    expect(toLabels("[m:margin] / [m:net] + [d:pname] + [d:rname]", fields)).toBe(
      "[Margin] / [Net amount] + [Product › Name] + [Returns › Name]",
    );
    expect(toIds("[margin] / [Net amount] + [Product › Name] + [Net amount~avg]", fields)).toBe(
      "[m:margin] / [m:net] + [d:pname] + [m:net~avg]",
    );
    const renamed = {
      ...model,
      measures: model.measures.map((m) => (m.id === "m:net" ? { ...m, label: "Revenue" } : m)),
    };
    expect(toLabels("[m:margin] / [m:net]", namedFields(renamed))).toBe("[Margin] / [Revenue]");
  });
});
