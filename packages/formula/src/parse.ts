/** Tokenizer and recursive-descent parser for the formula language. Pure and browser-safe. */

export type Span = { start: number; end: number };

export type BinaryOp = "+" | "-" | "*" | "/" | "=" | "!=" | "<" | "<=" | ">" | ">=" | "and" | "or";

export type Node = Span &
  (
    | { type: "number"; value: number }
    | { type: "text"; value: string }
    | { type: "boolean"; value: boolean }
    | { type: "null" }
    | { type: "ref"; id: string }
    | { type: "unary"; op: "-" | "not"; arg: Node }
    | { type: "binary"; op: BinaryOp; left: Node; right: Node }
    | { type: "call"; name: string; nameSpan: Span; args: Node[] }
  );

export type FormulaError = Span & { code: string; message: string };

export type Token = Span &
  (
    | { kind: "number"; value: number }
    | { kind: "text"; value: string }
    | { kind: "ref"; id: string }
    | { kind: "name"; value: string }
    | { kind: "op"; value: string }
    | { kind: "end" }
  );

export class ParseError extends Error {
  constructor(readonly error: FormulaError) {
    super(error.message);
  }
}

const fail = (start: number, end: number, message: string, code = "syntax"): never => {
  throw new ParseError({ code, message, start, end });
};

const OPS = ["<=", ">=", "!=", "<>", "+", "-", "*", "/", "=", "<", ">", "(", ")", ","];

/** Splits formula text into tokens; refs keep their id with doubled `]` undone. */
export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const start = i;
    if (c === "[") {
      let id = "";
      i++;
      for (;;) {
        if (i >= text.length) fail(start, text.length, "This field reference has no closing ]");
        const ch = text[i] as string;
        if (ch === "]") {
          if (text[i + 1] === "]") {
            id += "]";
            i += 2;
            continue;
          }
          i++;
          break;
        }
        id += ch;
        i++;
      }
      if (!id.trim()) fail(start, i, "A field reference needs a field between [ and ]");
      tokens.push({ kind: "ref", id, start, end: i });
      continue;
    }
    if (c === '"') {
      let value = "";
      i++;
      for (;;) {
        if (i >= text.length) fail(start, text.length, "This text has no closing quote");
        const ch = text[i] as string;
        if (ch === '"') {
          if (text[i + 1] === '"') {
            value += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        value += ch;
        i++;
      }
      tokens.push({ kind: "text", value, start, end: i });
      continue;
    }
    if (/[0-9.]/.test(c)) {
      const m = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(text.slice(i));
      if (!m) fail(start, start + 1, `Unexpected "${c}"`);
      const raw = (m as RegExpExecArray)[0];
      const value = Number(raw);
      if (!Number.isFinite(value)) fail(start, start + raw.length, "This number is too large");
      i += raw.length;
      if (/[A-Za-z_]/.test(text[i] ?? "")) fail(start, i + 1, "A number can't run into a name");
      tokens.push({ kind: "number", value, start, end: i });
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i)) as RegExpExecArray;
      i += m[0].length;
      tokens.push({ kind: "name", value: m[0].toLowerCase(), start, end: i });
      continue;
    }
    const op = OPS.find((o) => text.startsWith(o, i));
    if (!op) fail(start, start + 1, `"${c}" isn't part of the formula language`, "unexpected");
    const value = op === "<>" ? "!=" : (op as string);
    i += (op as string).length;
    tokens.push({ kind: "op", value, start, end: i });
  }
  tokens.push({ kind: "end", start: text.length, end: text.length });
  return tokens;
}

const KEYWORDS = new Set(["and", "or", "not", "true", "false", "null"]);

class Parser {
  private i = 0;
  private depth = 0;
  constructor(
    private readonly tokens: Token[],
    private readonly maxDepth: number,
  ) {}

  private peek(): Token {
    return this.tokens[this.i] as Token;
  }
  private next(): Token {
    return this.tokens[this.i++] as Token;
  }
  private isOp(value: string) {
    const t = this.peek();
    return t.kind === "op" && t.value === value;
  }
  private isName(value: string) {
    const t = this.peek();
    return t.kind === "name" && t.value === value;
  }
  private expect(value: string, what: string) {
    const t = this.peek();
    if (t.kind === "op" && t.value === value) return this.next();
    return fail(t.start, Math.max(t.end, t.start + 1), `Expected ${what}${found(t)}`);
  }
  private enter(t: Span) {
    if (++this.depth > this.maxDepth)
      fail(t.start, t.end, `The formula nests more than ${this.maxDepth} levels`, "too_deep");
  }

  parse(): Node {
    const node = this.or();
    const t = this.peek();
    if (t.kind !== "end")
      fail(t.start, t.end, `Expected an operator or the end of the formula${found(t)}`);
    return node;
  }

  private binary(next: () => Node, ops: string[], names = false): Node {
    let left = next();
    for (;;) {
      const t = this.peek();
      const op =
        names && t.kind === "name" && ops.includes(t.value)
          ? t.value
          : !names && t.kind === "op" && ops.includes(t.value)
            ? t.value
            : null;
      if (!op) return left;
      this.next();
      this.enter(t);
      const right = next();
      this.depth--;
      left = { type: "binary", op: op as BinaryOp, left, right, start: left.start, end: right.end };
    }
  }

  private or = (): Node => this.binary(this.and, ["or"], true);
  private and = (): Node => this.binary(this.not, ["and"], true);
  private not = (): Node => {
    if (this.isName("not")) {
      const t = this.next();
      this.enter(t);
      const arg = this.not();
      this.depth--;
      return { type: "unary", op: "not", arg, start: t.start, end: arg.end };
    }
    return this.comparison();
  };
  private comparison = (): Node => {
    const left = this.additive();
    const t = this.peek();
    if (t.kind === "op" && ["=", "!=", "<", "<=", ">", ">="].includes(t.value)) {
      this.next();
      const right = this.additive();
      const n = this.peek();
      if (n.kind === "op" && ["=", "!=", "<", "<=", ">", ">="].includes(n.value))
        fail(n.start, n.end, "Comparisons can't be chained; combine them with and");
      return {
        type: "binary",
        op: t.value as BinaryOp,
        left,
        right,
        start: left.start,
        end: right.end,
      };
    }
    return left;
  };
  private additive = (): Node => this.binary(this.multiplicative, ["+", "-"]);
  private multiplicative = (): Node => this.binary(this.unary, ["*", "/"]);
  private unary = (): Node => {
    if (this.isOp("-")) {
      const t = this.next();
      this.enter(t);
      const arg = this.unary();
      this.depth--;
      if (arg.type === "number")
        return { type: "number", value: -arg.value, start: t.start, end: arg.end };
      return { type: "unary", op: "-", arg, start: t.start, end: arg.end };
    }
    if (this.isOp("+")) {
      this.next();
      return this.unary();
    }
    return this.primary();
  };

  private primary(): Node {
    const t = this.next();
    switch (t.kind) {
      case "number":
        return { type: "number", value: t.value, start: t.start, end: t.end };
      case "text":
        return { type: "text", value: t.value, start: t.start, end: t.end };
      case "ref":
        return { type: "ref", id: t.id, start: t.start, end: t.end };
      case "name": {
        if (t.value === "true" || t.value === "false")
          return { type: "boolean", value: t.value === "true", start: t.start, end: t.end };
        if (t.value === "null") return { type: "null", start: t.start, end: t.end };
        if (KEYWORDS.has(t.value))
          return fail(t.start, t.end, `Expected an expression before "${t.value}"`);
        if (!this.isOp("("))
          return fail(
            t.start,
            t.end,
            `"${t.value}" isn't a value; put field names in brackets, like [${t.value}]`,
            "unknown_name",
          );
        this.next();
        this.enter(t);
        const args: Node[] = [];
        if (!this.isOp(")")) {
          for (;;) {
            args.push(this.or());
            if (this.isOp(",")) {
              this.next();
              continue;
            }
            break;
          }
        }
        const close = this.expect(")", `"," or ")" to close ${t.value}(`);
        this.depth--;
        return {
          type: "call",
          name: t.value,
          nameSpan: { start: t.start, end: t.end },
          args,
          start: t.start,
          end: close.end,
        };
      }
      case "op":
        if (t.value === "(") {
          this.enter(t);
          const inner = this.or();
          this.expect(")", '")"');
          this.depth--;
          return inner;
        }
        return fail(t.start, t.end, `Expected an expression${found(t)}`);
      case "end":
        return fail(t.start, t.end, "Expected an expression at the end", "unexpected_end");
    }
  }
}

function found(t: Token): string {
  switch (t.kind) {
    case "end":
      return " at the end";
    case "op":
      return `, found "${t.value}"`;
    case "name":
      return `, found "${t.value}"`;
    case "ref":
      return ", found a field";
    case "text":
      return ", found text";
    case "number":
      return ", found a number";
  }
}

/** Parses formula text to an AST, or returns the first problem with its position. */
export function parse(
  text: string,
  opts: { maxDepth?: number; maxChars?: number } = {},
): { ok: true; node: Node } | { ok: false; error: FormulaError } {
  const maxChars = opts.maxChars ?? 2000;
  if (text.length > maxChars)
    return {
      ok: false,
      error: {
        code: "too_long",
        message: `A formula can be at most ${maxChars} characters`,
        start: maxChars,
        end: text.length,
      },
    };
  try {
    const tokens = tokenize(text);
    return { ok: true, node: new Parser(tokens, opts.maxDepth ?? 20).parse() };
  } catch (e) {
    if (e instanceof ParseError) return { ok: false, error: e.error };
    throw e;
  }
}
