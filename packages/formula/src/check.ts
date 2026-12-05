/**
 * Type checking and expansion. A calculation's references are resolved through an environment,
 * other calculations are expanded inline (with cycle checks), and limits are enforced as
 * references are met, so an oversized expansion is never built.
 */
import { AGGREGATIONS, type Aggregation, CALC_LIMITS, type Calculation } from "@quackui/shared";
import { type FormulaError, type Node, parse, type Span } from "./parse.ts";

export type Kind = "number" | "text" | "date" | "boolean";
type Type = Kind | "null";
export type Role = "dimension" | "measure";

/** A physical dimension as a formula sees it; `table` is the table's key. */
export type EnvDimension = { id: string; label: string; kind: Kind; table: string };
/** A measure ref (`id` or `id~agg`): `kind` is its result, `rowKind` its column's (null = row count). */
export type EnvMeasure = {
  id: string;
  label: string;
  kind: Kind;
  table: string;
  rowKind: Kind | null;
  /** False for `id~agg` refs: `row()` takes the model measure itself. */
  plain: boolean;
};

export interface FormulaEnv {
  dimension(id: string): EnvDimension | undefined;
  measure(id: string): EnvMeasure | undefined;
  calculation(id: string): Calculation | undefined;
  /** True when `to` is `from` or reached from it through many-to-one joins. */
  reaches(from: string, to: string): boolean;
  /** A table key's display name, for messages. */
  tableLabel?(key: string): string;
}

/** Expanded expressions: every reference resolved to a column, row value or aggregate leaf. */
export type Expr =
  | { t: "lit"; kind: Type; value: number | string | boolean | null }
  | { t: "dim"; id: string; kind: Kind }
  | { t: "rowcol"; measure: string; kind: Kind }
  | { t: "leaf"; key: string; kind: Kind }
  | { t: "neg"; arg: Expr }
  | { t: "not"; arg: Expr }
  | { t: "bin"; op: BinOp; left: Expr; right: Expr }
  | { t: "fn"; name: string; args: Expr[] }
  /**
   * A value computed from other rows of the query's result (analytic-calculations): `arg` is a
   * measure expression, `dim` the `[Along]`/`[Within]` dimension id (null when not given).
   */
  | { t: "analytic"; fn: AnalyticFn; arg: Expr; dim: string | null; dimKind: Kind | null };
type BinOp = Extract<Node, { type: "binary" }>["op"];

/** An aggregate a measure calculation needs: a measure ref, or an aggregation of a row value. */
export type Leaf =
  | { key: string; kind: "measure"; ref: string; resultKind: Kind }
  | {
      key: string;
      kind: "aggregate";
      aggregation: Aggregation;
      /** The aggregated row-level expression, its type, tables and base table. */
      of: Expr;
      ofKind: Kind;
      ofId: string;
      tables: string[];
      base: string;
      resultKind: Kind;
    };

export type Analysis = {
  role: Role;
  kind: Kind;
  expr: Expr;
  ops: number;
  depth: number;
  /** Dimension calculations: every table read, and the base they are all reached from. */
  tables: string[];
  base: string | null;
  /** Measure calculations: aggregate leaves by key. */
  leaves: Map<string, Leaf>;
  /** Calculation ids this one depends on, directly or not. */
  dependsOn: Set<string>;
  /** The expanded expression holds an analytic function (analytic-calculations). */
  analytic: boolean;
};

export type Checked = { ok: true; analysis: Analysis } | { ok: false; error: FormulaError };

class Fail extends Error {
  constructor(readonly error: FormulaError) {
    super(error.message);
  }
}
const fail = (span: Span, message: string, code = "type"): never => {
  throw new Fail({ code, message, start: span.start, end: span.end });
};

const AGG = new Set<string>(AGGREGATIONS);
/** Functions computed from other rows of the query's result (analytic-calculations). */
export const ANALYTIC_FUNCTIONS = [
  "running_total",
  "rank",
  "percent_of_total",
  "previous",
  "year_ago",
] as const;
export type AnalyticFn = (typeof ANALYTIC_FUNCTIONS)[number];
const ANALYTIC = new Set<string>(ANALYTIC_FUNCTIONS);
/** Analytic functions whose dimension is optional (`[Within]`); the others need `[Along]`. */
const WITHIN = new Set<string>(["rank", "percent_of_total"]);
const FUNCTIONS = new Set([
  "if",
  "coalesce",
  "nullif",
  "is_null",
  "abs",
  "round",
  "floor",
  "ceil",
  "concat",
  "upper",
  "lower",
  "trim",
  "length",
  "substring",
  "contains",
  "replace",
  "left",
  "right",
  "year",
  "quarter",
  "month",
  "day",
  "days_between",
  "date_trunc",
  "date_add",
  "weekday",
  "iso_week",
  "iso_year",
  "date",
  "row",
  ...AGGREGATIONS,
  ...ANALYTIC_FUNCTIONS,
]);
/** The analytic functions an expression uses, each with its dimension (null when none). */
export function analyticUses(e: Expr): { fn: AnalyticFn; dim: string | null }[] {
  const out: { fn: AnalyticFn; dim: string | null }[] = [];
  const go = (x: Expr) => {
    switch (x.t) {
      case "analytic":
        out.push({ fn: x.fn, dim: x.dim });
        return go(x.arg);
      case "neg":
      case "not":
        return go(x.arg);
      case "bin":
        go(x.left);
        return go(x.right);
      case "fn":
        for (const a of x.args) go(a);
        return;
      default:
        return;
    }
  };
  go(e);
  return out;
}

/** Function names, for the editor's function list. */
export const FUNCTION_NAMES = [...FUNCTIONS];

/** Units `date_trunc` and `date_add` accept, written as lowercase text literals. */
export const TRUNC_UNITS = ["week", "month", "quarter", "year"] as const;
export const ADD_UNITS = ["day", "week", "month", "quarter", "year"] as const;
/** The largest `date_add` count, either way; larger counts are empty when the query runs. */
export const MAX_DATE_ADD = 100_000;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isValidDate(v: string): boolean {
  if (!DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

const KIND_NAME: Record<Type, string> = {
  number: "a number",
  text: "text",
  date: "a date",
  boolean: "true/false",
  null: "empty",
};

type Ctx = "dimension" | "measure" | "aggregate";

type Walk = {
  role: Role;
  ops: number;
  tables: Set<string>;
  leaves: Map<string, Leaf>;
  dependsOn: Set<string>;
  /** Label of what is being checked, for limit messages. */
  selfId: string | null;
  /** Inside an analytic function's value, where another one would nest. */
  inAnalytic: boolean;
  /** An analytic function was met, here or in a referenced calculation. */
  analytic: boolean;
};

/**
 * Checks calculations against one environment, memoising each by id. Use one per request or
 * edit: results depend on the environment.
 */
export class Analyzer {
  private memo = new Map<string, Checked>();
  private stack: string[] = [];

  constructor(
    private readonly env: FormulaEnv,
    /** Maps text between brackets to a field id (the editor resolves labels). */
    private readonly resolveRef: (inner: string) => string | { error: string } = (s) => s,
  ) {}

  labelOf(id: string): string {
    return (
      this.env.calculation(id)?.label ??
      this.env.dimension(id)?.label ??
      this.env.measure(id)?.label ??
      id
    );
  }

  /** A stored calculation, by id from the environment. */
  calculation(id: string): Checked | undefined {
    const calc = this.env.calculation(id);
    if (!calc) return undefined;
    const hit = this.memo.get(id);
    if (hit) return hit;
    if (this.stack.includes(id)) {
      // Reported by the referencing walk; never memoised as a result.
      return {
        ok: false,
        error: { code: "cycle", message: "cycle", start: 0, end: calc.formula.length },
      };
    }
    this.stack.push(id);
    let out: Checked;
    try {
      out = this.check(calc.formula, calc.role, id);
    } finally {
      this.stack.pop();
    }
    this.memo.set(id, out);
    return out;
  }

  /** Checks formula text as the given role; `selfId` is the calculation's own id, if any. */
  check(text: string, role: Role, selfId: string | null = null): Checked {
    const parsed = parse(text, {
      maxDepth: CALC_LIMITS.depth,
      maxChars: CALC_LIMITS.formulaChars,
    });
    if (!parsed.ok) return parsed;
    const w: Walk = {
      role,
      ops: 0,
      tables: new Set(),
      leaves: new Map(),
      dependsOn: new Set(),
      selfId,
      inAnalytic: false,
      analytic: false,
    };
    const own = selfId !== null && !this.stack.includes(selfId);
    if (own) this.stack.push(selfId as string);
    try {
      const res = this.walk(parsed.node, role === "dimension" ? "dimension" : "measure", w);
      const whole = { start: 0, end: text.length };
      if (res.type === "null")
        fail(whole, "This formula is always empty; give it a value", "constant");
      if (res.depth > CALC_LIMITS.depth)
        fail(whole, `This formula nests more than ${CALC_LIMITS.depth} levels`, "too_deep");
      let base: string | null = null;
      if (role === "dimension") {
        if (!w.tables.size)
          fail(whole, "A dimension calculation needs at least one field", "constant");
        base = this.baseOf([...w.tables], whole);
      } else if (!w.leaves.size) {
        fail(
          whole,
          "A measure calculation needs an aggregate, such as a measure or sum([...])",
          "constant",
        );
      }
      return {
        ok: true,
        analysis: {
          role,
          kind: res.type as Kind,
          expr: res.expr,
          ops: w.ops,
          depth: res.depth,
          tables: [...w.tables].sort(),
          base,
          leaves: w.leaves,
          dependsOn: w.dependsOn,
          analytic: w.analytic,
        },
      };
    } catch (e) {
      if (e instanceof Fail) return { ok: false, error: e.error };
      throw e;
    } finally {
      if (own) this.stack.pop();
    }
  }

  private baseOf(tables: string[], span: Span): string {
    const sorted = [...tables].sort();
    const base = sorted.find((t) => sorted.every((o) => this.env.reaches(t, o)));
    if (base) return base;
    const name = (k: string) => this.env.tableLabel?.(k) ?? k;
    return fail(
      span,
      `No referenced table reaches both ${name(sorted[0] as string)} and ${name(sorted.find((o) => !this.env.reaches(sorted[0] as string, o)) as string)} through joins`,
      "no_base",
    );
  }

  private count(w: Walk, n: number, span: Span) {
    w.ops += n;
    if (w.ops > CALC_LIMITS.ops)
      fail(
        span,
        `This formula is too large: over ${CALC_LIMITS.ops} operations once its references are expanded`,
        "too_large",
      );
  }

  private addLeaf(w: Walk, leaf: Leaf, span: Span) {
    if (!w.leaves.has(leaf.key)) {
      w.leaves.set(leaf.key, leaf);
      if (w.leaves.size > CALC_LIMITS.aggregates)
        fail(
          span,
          `This formula uses more than ${CALC_LIMITS.aggregates} different aggregates`,
          "too_many_aggregates",
        );
    }
  }

  private refId(node: Extract<Node, { type: "ref" }>): string {
    const r = this.resolveRef(node.id);
    if (typeof r !== "string") return fail(node, r.error, "unknown_field");
    return r;
  }

  /** A referenced calculation, checked; failures are reported at the reference. */
  private sub(id: string, span: Span, w: Walk): Analysis {
    if (id === w.selfId || this.stack.includes(id)) {
      const other = w.selfId && w.selfId !== id ? w.selfId : (this.stack.at(-1) ?? id);
      const names =
        other === id
          ? `[${this.labelOf(id)}] references itself`
          : `[${this.labelOf(other)}] and [${this.labelOf(id)}] reference each other`;
      return fail(span, `${names}, which makes a cycle`, "cycle");
    }
    const checked = this.calculation(id) as Checked;
    if (!checked.ok) {
      if (checked.error.code === "cycle" || checked.error.message.includes("cycle"))
        return fail(span, checked.error.message, "cycle");
      if (checked.error.code === "too_large") return fail(span, checked.error.message, "too_large");
      return fail(
        span,
        `[${this.labelOf(id)}] has a problem: ${checked.error.message}`,
        "broken_reference",
      );
    }
    w.dependsOn.add(id);
    for (const d of checked.analysis.dependsOn) w.dependsOn.add(d);
    return checked.analysis;
  }

  private walk(node: Node, ctx: Ctx, w: Walk): { expr: Expr; type: Type; depth: number } {
    switch (node.type) {
      case "number":
        this.count(w, 1, node);
        return { expr: { t: "lit", kind: "number", value: node.value }, type: "number", depth: 1 };
      case "text":
        this.count(w, 1, node);
        return { expr: { t: "lit", kind: "text", value: node.value }, type: "text", depth: 1 };
      case "boolean":
        this.count(w, 1, node);
        return {
          expr: { t: "lit", kind: "boolean", value: node.value },
          type: "boolean",
          depth: 1,
        };
      case "null":
        this.count(w, 1, node);
        return { expr: { t: "lit", kind: "null", value: null }, type: "null", depth: 1 };
      case "ref":
        return this.ref(node, ctx, w);
      case "unary": {
        this.count(w, 1, node);
        const arg = this.walk(node.arg, ctx, w);
        const want: Kind = node.op === "not" ? "boolean" : "number";
        if (arg.type !== want && arg.type !== "null")
          fail(
            node.arg,
            `${node.op === "not" ? "not" : "-"} takes ${KIND_NAME[want]}, not ${KIND_NAME[arg.type]}`,
          );
        return {
          expr: node.op === "not" ? { t: "not", arg: arg.expr } : { t: "neg", arg: arg.expr },
          type: want,
          depth: arg.depth + 1,
        };
      }
      case "binary": {
        this.count(w, 1, node);
        const l = this.walk(node.left, ctx, w);
        const r = this.walk(node.right, ctx, w);
        const flat = (child: Node, d: number) =>
          child.type === "binary" && child.op === node.op ? d : d + 1;
        const depth = Math.max(flat(node.left, l.depth), flat(node.right, r.depth));
        const expr: Expr = { t: "bin", op: node.op, left: l.expr, right: r.expr };
        const op = node.op;
        if (op === "and" || op === "or") {
          for (const [side, n] of [
            [l, node.left],
            [r, node.right],
          ] as const)
            if (side.type !== "boolean" && side.type !== "null")
              fail(n, `${op} takes true/false values, not ${KIND_NAME[side.type]}`);
          return { expr, type: "boolean", depth };
        }
        if (op === "+" || op === "-" || op === "*" || op === "/") {
          for (const [side, n] of [
            [l, node.left],
            [r, node.right],
          ] as const)
            if (side.type !== "number" && side.type !== "null")
              fail(n, `${op} takes numbers, not ${KIND_NAME[side.type]}`);
          return { expr, type: "number", depth };
        }
        // Comparisons: same type, no conversion; order needs numbers, text or dates.
        if (l.type !== "null" && r.type !== "null" && l.type !== r.type)
          fail(
            node,
            `${op} compares values of one type, not ${KIND_NAME[l.type]} and ${KIND_NAME[r.type]}`,
          );
        const t = l.type === "null" ? r.type : l.type;
        if (op !== "=" && op !== "!=" && t === "boolean")
          fail(node, `${op} can't order true/false values`);
        return { expr, type: "boolean", depth };
      }
      case "call":
        return this.call(node, ctx, w);
    }
  }

  private ref(
    node: Extract<Node, { type: "ref" }>,
    ctx: Ctx,
    w: Walk,
  ): { expr: Expr; type: Type; depth: number } {
    const id = this.refId(node);
    const label = (s: string) => `[${s}]`;
    if (this.env.calculation(id)) {
      const a = this.sub(id, node, w);
      this.count(w, a.ops, node);
      const name = label(this.labelOf(id));
      if (ctx === "dimension" && a.role === "measure")
        fail(node, `${name} is a measure calculation; a dimension works row by row`, "role");
      if (ctx === "measure" && a.role === "dimension")
        fail(node, `${name} is a dimension; use it inside an aggregate, like sum(${name})`, "role");
      if (ctx === "aggregate" && a.role === "measure")
        fail(node, `Aggregates can't be nested: ${name} is already a measure`, "nested_aggregate");
      if (a.analytic) {
        if (w.inAnalytic)
          fail(
            node,
            `Analytic functions can't be nested: ${name} already uses one`,
            "nested_analytic",
          );
        w.analytic = true;
      }
      if (a.role === "dimension") for (const t of a.tables) w.tables.add(t);
      else for (const leaf of a.leaves.values()) this.addLeaf(w, leaf, node);
      return { expr: a.expr, type: a.kind, depth: a.depth };
    }
    this.count(w, 1, node);
    const dim = this.env.dimension(id);
    if (dim) {
      if (ctx === "measure")
        fail(
          node,
          `${label(dim.label)} is a dimension; use it inside an aggregate, like sum(${label(dim.label)})`,
          "role",
        );
      w.tables.add(dim.table);
      return { expr: { t: "dim", id: dim.id, kind: dim.kind }, type: dim.kind, depth: 1 };
    }
    const m = this.env.measure(id);
    if (m) {
      if (ctx === "dimension")
        fail(
          node,
          `${label(m.label)} is a measure; a dimension works row by row, so use row(${label(m.label)})`,
          "role",
        );
      if (ctx === "aggregate")
        fail(
          node,
          `Aggregates can't be nested: ${label(m.label)} is already a measure`,
          "nested_aggregate",
        );
      const key = `m:${m.id}`;
      this.addLeaf(w, { key, kind: "measure", ref: m.id, resultKind: m.kind }, node);
      return { expr: { t: "leaf", key, kind: m.kind }, type: m.kind, depth: 1 };
    }
    return fail(node, `No field ${label(node.id)} in this model`, "unknown_field");
  }

  private call(
    node: Extract<Node, { type: "call" }>,
    ctx: Ctx,
    w: Walk,
  ): { expr: Expr; type: Type; depth: number } {
    const name = node.name;
    if (!FUNCTIONS.has(name))
      return fail(node.nameSpan, `There is no function "${name}"`, "unknown_function");
    this.count(w, 1, node);
    const n = node.args.length;
    const arity = (min: number, max: number) => {
      if (n < min || n > max)
        fail(
          node,
          min === max
            ? `${name}() takes ${min} argument${min === 1 ? "" : "s"}`
            : max === Number.POSITIVE_INFINITY
              ? `${name}() takes at least ${min} argument${min === 1 ? "" : "s"}`
              : `${name}() takes ${min} to ${max} arguments`,
          "arity",
        );
    };

    if (AGG.has(name)) return this.aggregate(node, name as Aggregation, ctx, w);
    if (ANALYTIC.has(name)) return this.analytic(node, name as AnalyticFn, ctx, w);
    if (name === "row") {
      arity(1, 1);
      const arg = node.args[0] as Node;
      if (ctx !== "dimension") fail(node, "row() works only in dimension calculations", "role");
      if (arg.type !== "ref") return fail(arg, "row() takes one measure, like row([Quantity])");
      const id = this.refId(arg);
      if (this.env.calculation(id))
        return fail(arg, `row() takes a model measure; [${this.labelOf(id)}] is a calculation`);
      const m = this.env.measure(id);
      if (!m || !m.plain)
        return fail(
          arg,
          `row() takes a model measure; ${this.env.dimension(id) ? `[${this.labelOf(id)}] is a dimension` : `there is no measure [${arg.id}]`}`,
        );
      if (m.rowKind === null)
        return fail(arg, `[${m.label}] counts rows, so it has no value on each row`);
      this.count(w, 1, arg);
      w.tables.add(m.table);
      return { expr: { t: "rowcol", measure: m.id, kind: m.rowKind }, type: m.rowKind, depth: 2 };
    }
    if (name === "date") {
      arity(1, 1);
      const arg = node.args[0] as Node;
      if (arg.type !== "text")
        return fail(arg, 'date() takes a date in quotes, like date("2026-01-31")');
      if (!isValidDate(arg.value))
        return fail(arg, `"${arg.value}" isn't a date that exists (use YYYY-MM-DD)`, "bad_date");
      this.count(w, 1, arg);
      return { expr: { t: "lit", kind: "date", value: arg.value }, type: "date", depth: 1 };
    }

    const args = node.args.map((a) => this.walk(a, ctx, w));
    const depth = 1 + Math.max(0, ...args.map((a) => a.depth));
    const out = (type: Type): { expr: Expr; type: Type; depth: number } => ({
      expr: { t: "fn", name, args: args.map((a) => a.expr) },
      type,
      depth,
    });
    const want = (i: number, kind: Kind) => {
      const a = args[i];
      if (a && a.type !== kind && a.type !== "null")
        fail(
          node.args[i] as Node,
          `${name}() takes ${KIND_NAME[kind]} here, not ${KIND_NAME[a.type]}`,
        );
    };
    /** One shared type across the given args (empty values fit any). */
    const same = (from: number): Type => {
      let t: Type = "null";
      for (let i = from; i < args.length; i++) {
        const a = args[i] as { type: Type };
        if (a.type === "null") continue;
        if (t !== "null" && a.type !== t)
          fail(
            node.args[i] as Node,
            `${name}() needs values of one type; this is ${KIND_NAME[a.type]}, not ${KIND_NAME[t]}`,
          );
        t = a.type;
      }
      return t;
    };
    const literalInt = (i: number, min: number, max: number, what: string) => {
      const a = node.args[i];
      if (a?.type !== "number") return false;
      if (!Number.isInteger(a.value) || a.value < min || a.value > max)
        fail(a, `${what}`, "bad_argument");
      return true;
    };

    const unit = (i: number, allowed: readonly string[]) => {
      const a = node.args[i] as Node;
      if (a.type !== "text" || !allowed.includes(a.value))
        fail(
          a,
          `${name}() unit must be one of ${allowed.map((u) => `"${u}"`).join(", ")}, written in the formula`,
          "bad_argument",
        );
    };

    switch (name) {
      case "if": {
        arity(2, 3);
        want(0, "boolean");
        return out(same(1));
      }
      case "coalesce":
        arity(1, Number.POSITIVE_INFINITY);
        return out(same(0));
      case "nullif":
        arity(2, 2);
        return out(same(0));
      case "is_null":
        arity(1, 1);
        return out("boolean");
      case "abs":
      case "floor":
      case "ceil":
        arity(1, 1);
        want(0, "number");
        return out("number");
      case "round":
        arity(1, 2);
        want(0, "number");
        if (
          n === 2 &&
          !literalInt(1, -10, 10, "round() digits must be a whole number from -10 to 10")
        )
          fail(node.args[1] as Node, "round() digits must be a number written in the formula");
        return out("number");
      case "concat":
        arity(1, Number.POSITIVE_INFINITY);
        return out("text");
      case "upper":
      case "lower":
      case "trim":
        arity(1, 1);
        want(0, "text");
        return out("text");
      case "length":
        arity(1, 1);
        want(0, "text");
        return out("number");
      case "substring":
        arity(2, 3);
        want(0, "text");
        want(1, "number");
        want(2, "number");
        literalInt(
          1,
          1,
          Number.MAX_SAFE_INTEGER,
          "substring() start must be a whole number, 1 or more",
        );
        literalInt(
          2,
          0,
          Number.MAX_SAFE_INTEGER,
          "substring() length must be a whole number, 0 or more",
        );
        return out("text");
      case "contains":
        arity(2, 2);
        want(0, "text");
        want(1, "text");
        return out("boolean");
      case "replace":
        arity(3, 3);
        want(0, "text");
        want(1, "text");
        want(2, "text");
        return out("text");
      case "left":
      case "right":
        arity(2, 2);
        want(0, "text");
        want(1, "number");
        literalInt(
          1,
          0,
          Number.MAX_SAFE_INTEGER,
          `${name}() count must be a whole number, 0 or more`,
        );
        return out("text");
      case "year":
      case "quarter":
      case "month":
      case "day":
        arity(1, 1);
        want(0, "date");
        return out("number");
      case "days_between":
        arity(2, 2);
        want(0, "date");
        want(1, "date");
        return out("number");
      case "weekday":
      case "iso_week":
      case "iso_year":
        arity(1, 1);
        want(0, "date");
        return out("number");
      case "date_trunc":
        arity(2, 2);
        unit(0, TRUNC_UNITS);
        want(1, "date");
        return out("date");
      case "date_add":
        arity(3, 3);
        want(0, "date");
        want(1, "number");
        unit(2, ADD_UNITS);
        literalInt(
          1,
          -MAX_DATE_ADD,
          MAX_DATE_ADD,
          `date_add() count must be a whole number from -${MAX_DATE_ADD.toLocaleString("en")} to ${MAX_DATE_ADD.toLocaleString("en")}`,
        );
        return out("date");
    }
    return fail(node.nameSpan, `There is no function "${name}"`, "unknown_function");
  }

  private analytic(
    node: Extract<Node, { type: "call" }>,
    fn: AnalyticFn,
    ctx: Ctx,
    w: Walk,
  ): { expr: Expr; type: Type; depth: number } {
    if (ctx === "dimension")
      return fail(
        node,
        `${fn}() works only in measure calculations; it compares rows of a result`,
        "role",
      );
    if (ctx === "aggregate")
      return fail(node, `${fn}() can't be used inside an aggregate`, "nested_aggregate");
    if (w.inAnalytic) return fail(node, "Analytic functions can't be nested", "nested_analytic");
    const within = WITHIN.has(fn);
    const n = node.args.length;
    if (within ? n < 1 || n > 2 : n !== 2)
      return fail(
        node,
        within
          ? `${fn}() takes a value and an optional dimension, like ${fn}([Net amount], [Year])`
          : `${fn}() takes a value and a dimension, like ${fn}([Net amount], [Year])`,
        "arity",
      );
    w.inAnalytic = true;
    let value: { expr: Expr; type: Type; depth: number };
    try {
      value = this.walk(node.args[0] as Node, "measure", w);
    } finally {
      w.inAnalytic = false;
    }
    if (value.type !== "number" && value.type !== "null")
      fail(node.args[0] as Node, `${fn}() takes a number, not ${KIND_NAME[value.type]}`);
    let dim: string | null = null;
    let dimKind: Kind | null = null;
    const arg = node.args[1];
    if (arg) {
      const needs = `${fn}()'s second argument must be a dimension, like [Year]`;
      if (arg.type !== "ref") return fail(arg, needs, "bad_argument");
      const id = this.refId(arg);
      if (this.env.calculation(id)) {
        const a = this.sub(id, arg, w);
        if (a.role !== "dimension")
          fail(arg, `${needs}; [${this.labelOf(id)}] is a measure calculation`, "bad_argument");
        dimKind = a.kind;
      } else {
        const d = this.env.dimension(id);
        if (!d)
          return fail(
            arg,
            this.env.measure(id)
              ? `${needs}; [${this.labelOf(id)}] is a measure`
              : `No field [${arg.id}] in this model`,
            this.env.measure(id) ? "bad_argument" : "unknown_field",
          );
        dimKind = d.kind;
      }
      this.count(w, 1, arg);
      dim = id;
      if (fn === "year_ago" && dimKind !== "date" && dimKind !== "number")
        fail(
          arg,
          `year_ago() needs a date or number dimension; [${this.labelOf(id)}] is ${KIND_NAME[dimKind]}`,
          "bad_argument",
        );
    }
    // The call itself was counted by `call()`.
    w.analytic = true;
    return {
      expr: { t: "analytic", fn, arg: value.expr, dim, dimKind },
      type: "number",
      depth: value.depth + 1,
    };
  }

  private aggregate(
    node: Extract<Node, { type: "call" }>,
    agg: Aggregation,
    ctx: Ctx,
    w: Walk,
  ): { expr: Expr; type: Type; depth: number } {
    if (ctx === "aggregate") return fail(node, "Aggregates can't be nested", "nested_aggregate");
    if (ctx === "dimension")
      return fail(
        node,
        `${agg}() works only in measure calculations; a dimension works row by row`,
        "role",
      );
    if (node.args.length !== 1) return fail(node, `${agg}() takes one field`, "arity");
    const arg = node.args[0] as Node;
    if (arg.type === "call" && AGG.has(arg.name))
      return fail(arg, "Aggregates can't be nested", "nested_aggregate");
    if (arg.type !== "ref")
      return fail(
        arg,
        `${agg}() takes one dimension or dimension calculation, like ${agg}([Price])`,
      );
    const id = this.refId(arg);
    const inner: Walk = { ...w, tables: new Set(), leaves: new Map() };
    const res = this.walk(arg, "aggregate", inner);
    w.ops = inner.ops;
    const kind = res.type as Kind;
    if ((agg === "sum" || agg === "avg") && kind !== "number")
      fail(arg, `${agg}() takes a number; [${this.labelOf(id)}] is ${KIND_NAME[kind]}`);
    const tables = [...inner.tables].sort();
    const calc = this.env.calculation(id);
    const base = calc
      ? ((this.calculation(id) as { analysis: Analysis }).analysis.base as string)
      : (this.env.dimension(id) as EnvDimension).table;
    const key = `${agg}:${id}`;
    const resultKind: Kind = agg === "min" || agg === "max" ? kind : "number";
    this.addLeaf(
      w,
      {
        key,
        kind: "aggregate",
        aggregation: agg,
        of: res.expr,
        ofKind: kind,
        ofId: id,
        tables,
        base,
        resultKind,
      },
      node,
    );
    this.count(w, 1, node);
    return { expr: { t: "leaf", key, kind: resultKind }, type: resultKind, depth: res.depth + 1 };
  }
}
