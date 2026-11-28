import { type Join, refKey } from "@quackui/shared";

export { refKey };

export type GraphProblem =
  | { kind: "cycle"; joinId: string }
  | { kind: "ambiguous"; joinId: string; from: string; to: string };

type Edge = { join: Join; to: string };

function adjacency(joins: Join[]): Map<string, Edge[]> {
  const adj = new Map<string, Edge[]>();
  for (const j of joins) {
    const from = refKey(j.from.table);
    const list = adj.get(from) ?? [];
    list.push({ join: j, to: refKey(j.to.table) });
    adj.set(from, list);
  }
  return adj;
}

/** Cycles and tables that reach the same table by two different join paths. */
export function joinGraphProblems(joins: Join[]): GraphProblem[] {
  const adj = adjacency(joins);
  const problems: GraphProblem[] = [];
  // Cycle detection (white/grey/black DFS).
  const state = new Map<string, 1 | 2>();
  let cyclic = false;
  const visit = (n: string) => {
    state.set(n, 1);
    for (const e of adj.get(n) ?? []) {
      const s = state.get(e.to);
      if (s === 1) {
        cyclic = true;
        if (!problems.some((p) => p.joinId === e.join.id))
          problems.push({ kind: "cycle", joinId: e.join.id });
      } else if (s === undefined) visit(e.to);
    }
    state.set(n, 2);
  };
  for (const n of [...adj.keys()].sort()) if (!state.has(n)) visit(n);
  if (cyclic) return problems;

  // Ambiguity: from every start, each reachable table must be reached by exactly one path.
  const seen = new Set<string>();
  for (const start of [...adj.keys()].sort()) {
    const reached = new Set<string>();
    const walk = (n: string) => {
      for (const e of adj.get(n) ?? []) {
        if (reached.has(e.to)) {
          const key = `${start}>${e.to}`;
          if (!seen.has(key)) {
            seen.add(key);
            problems.push({ kind: "ambiguous", joinId: e.join.id, from: start, to: e.to });
          }
          continue;
        }
        reached.add(e.to);
        walk(e.to);
      }
    };
    walk(start);
  }
  return problems;
}

/** Tables reachable from `from` by following joins (excluding `from` itself unless cyclic). */
export function reachable(joins: Join[], from: string): Set<string> {
  const adj = adjacency(joins);
  const out = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const n = stack.pop() as string;
    for (const e of adj.get(n) ?? []) {
      if (!out.has(e.to)) {
        out.add(e.to);
        stack.push(e.to);
      }
    }
  }
  return out;
}
