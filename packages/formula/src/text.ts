/** Formula text helpers: printing ASTs and switching references between ids and labels. */
import { type Node, ParseError, tokenize } from "./parse.ts";

/** A bracketed reference: `]` doubled inside. */
export const refText = (inner: string) => `[${inner.replaceAll("]", "]]")}]`;

/** A text literal: `"` doubled inside. */
export const textLiteral = (value: string) => `"${value.replaceAll('"', '""')}"`;

const PRECEDENCE: Record<string, number> = {
  or: 1,
  and: 2,
  "=": 4,
  "!=": 4,
  "<": 4,
  "<=": 4,
  ">": 4,
  ">=": 4,
  "+": 5,
  "-": 5,
  "*": 6,
  "/": 6,
};

/** Prints an AST back to formula text, with references by id (or as `ref` renders them). */
export function print(node: Node, ref: (id: string) => string = refText): string {
  const go = (n: Node, parent: number, right = false): string => {
    switch (n.type) {
      case "number":
        return n.value < 0 && parent > 0 ? `(${n.value})` : String(n.value);
      case "text":
        return textLiteral(n.value);
      case "boolean":
        return String(n.value);
      case "null":
        return "null";
      case "ref":
        return ref(n.id);
      case "unary": {
        const inner = n.op === "not" ? `not ${go(n.arg, 3)}` : `-${go(n.arg, 7)}`;
        const own = n.op === "not" ? 3 : 7;
        return own < parent ? `(${inner})` : inner;
      }
      case "binary": {
        const own = PRECEDENCE[n.op] as number;
        const text = `${go(n.left, own)} ${n.op} ${go(n.right, own, true)}`;
        return own < parent || (right && own === parent) ? `(${text})` : text;
      }
      case "call":
        return `${n.name}(${n.args.map((a) => go(a, 0)).join(", ")})`;
    }
  };
  return go(node, 0);
}

/**
 * Rewrites each bracketed reference with `map(inner)`, keeping everything else as typed.
 * `map` returns the new inner text, or null to keep the reference as it is. Returns null
 * when the text can't be tokenized.
 */
export function mapRefs(text: string, map: (inner: string) => string | null): string | null {
  let tokens: ReturnType<typeof tokenize>;
  try {
    tokens = tokenize(text);
  } catch (e) {
    if (e instanceof ParseError) return null;
    throw e;
  }
  let out = "";
  let at = 0;
  for (const t of tokens) {
    if (t.kind !== "ref") continue;
    const next = map(t.id);
    if (next === null) continue;
    out += text.slice(at, t.start) + refText(next);
    at = t.end;
  }
  return out + text.slice(at);
}

/** The ids a formula's text references, in order of first use; empty when it can't be read. */
export function referencedIds(text: string): string[] {
  const ids = new Set<string>();
  mapRefs(text, (id) => {
    ids.add(id);
    return null;
  });
  return [...ids];
}
