import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Dimension, Measure, ModelDefinition } from "@quackui/shared";
import { type Fixture, fixtureFrom, makeDb } from "./fixtures.ts";

const ref = (table: string) => ({ alias: "e", schema: "main", table });
const dim = (id: string, table: string, column: string, kind: Dimension["kind"]): Dimension => ({
  id,
  label: id,
  table: ref(table),
  column,
  kind,
});
const measure = (
  id: string,
  table: string,
  column: string | null,
  aggregation: Measure["aggregation"],
  additivity: Measure["additivity"] = { kind: "additive" },
): Measure => ({ id, label: id, table: ref(table), column, aggregation, additivity });
const join1 = (id: string, from: string, fc: string[], to: string, tc: string[]) => ({
  id,
  from: { table: ref(from), columns: fc },
  to: { table: ref(to), columns: tc },
});

export const edgeDef: ModelDefinition = {
  tables: [
    ...["f1", "f2", "f3", "fe", "snap", "ev"].map((t) => ({
      id: `t:${t}`,
      ref: ref(t),
      role: "fact" as const,
      label: t,
    })),
    ...["p", "g", "c"].map((t) => ({
      id: `t:${t}`,
      ref: ref(t),
      role: "dimension" as const,
      label: t,
    })),
  ],
  dimensions: [
    dim("d:pname", "p", "pname", "text"),
    dim("d:gname", "g", "gname", "text"),
    dim("d:code", "p", "code", "text"),
    dim("d:cname", "c", "cname", "text"),
    dim("d:snapd", "snap", "d", "date"),
    dim("d:evts", "ev", "ts", "date"),
    dim("d:evkind", "ev", "kind", "text"),
    dim('d:we"ird', "p", 'we"ird col', "text"),
  ],
  measures: [
    measure("m:qty", "f1", "qty", "sum"),
    measure("m:amt", "f2", "amt", "sum"),
    measure("m:n", "f3", "n", "sum"),
    measure("m:x", "fe", "x", "sum"),
    measure("m:lvl", "snap", "lvl", "sum", { kind: "semi_additive", over: "d:snapd" }),
    measure("m:lvl2", "snap", "lvl2", "max", { kind: "semi_additive", over: "d:snapd" }),
    measure("m:price", "p", "price", "avg", { kind: "non_additive" }),
    measure("m:evcount", "ev", null, "count"),
    measure("m:maxd", "snap", "d", "max", { kind: "non_additive" }),
  ],
  joins: [
    join1("j:f1p", "f1", ["p_id"], "p", ["p_id"]),
    join1("j:pg", "p", ["g_id"], "g", ["g_id"]),
    join1("j:f1c", "f1", ["c1", "c2"], "c", ["c1", "c2"]),
    join1("j:f2p", "f2", ["p_id"], "p", ["p_id"]),
    join1("j:f3p", "f3", ["p_id"], "p", ["p_id"]),
    join1("j:fep", "fe", ["p_id"], "p", ["p_id"]),
    join1("j:snapp", "snap", ["p_id"], "p", ["p_id"]),
  ],
  hierarchies: [],
};

let edge: Promise<Fixture> | null = null;
export function edgeModel(): Promise<Fixture> {
  edge ??= (async () => {
    const dir = mkdtempSync(join(tmpdir(), "quackui-edge-"));
    const file = join(dir, "edge.duckdb");
    await makeDb(file, [
      "CREATE TABLE g (g_id INTEGER PRIMARY KEY, gname VARCHAR)",
      "INSERT INTO g VALUES (1, 'G1'), (2, 'G2')",
      `CREATE TABLE p (p_id INTEGER PRIMARY KEY, pname VARCHAR, g_id INTEGER, code INTEGER, price DOUBLE, "we""ird col" VARCHAR)`,
      "INSERT INTO p VALUES (1, 'A', 1, 101, 10, 'x'), (2, 'B', 1, 102, 20, 'y'), (3, 'C', 2, 203, 30, 'z'), (4, 'D', 2, NULL, 40, 'w')",
      "CREATE TABLE c (c1 INTEGER, c2 INTEGER, cname VARCHAR, PRIMARY KEY (c1, c2))",
      "INSERT INTO c VALUES (1, 1, 'C11'), (1, 2, 'C12')",
      "CREATE TABLE f1 (p_id INTEGER, c1 INTEGER, c2 INTEGER, qty INTEGER)",
      "INSERT INTO f1 VALUES (1, 1, 1, 5), (2, 1, 2, 7), (99, 1, 1, 11), (NULL, NULL, NULL, 13)",
      "CREATE TABLE f2 (p_id INTEGER, amt INTEGER)",
      "INSERT INTO f2 VALUES (2, 100), (3, 300)",
      "CREATE TABLE f3 (p_id INTEGER, n INTEGER)",
      "INSERT INTO f3 VALUES (3, 1000), (4, 4000), (NULL, 5)",
      "CREATE TABLE fe (p_id INTEGER, x INTEGER)",
      "CREATE TABLE snap (p_id INTEGER, d DATE, lvl INTEGER, lvl2 INTEGER)",
      "INSERT INTO snap VALUES (1, DATE '2024-01-07', 10, 1), (1, DATE '2024-01-14', 12, 2), (2, DATE '2024-01-14', 20, 3), (3, NULL, 30, 4)",
      "CREATE TABLE ev (ts TIMESTAMP, kind VARCHAR)",
      "INSERT INTO ev VALUES ('2024-03-01 00:00:00', 'a'), ('2024-03-01 23:59:59', 'b'), ('2024-03-02 00:00:00', 'c'), ('2024-02-29 23:59:59', 'd')",
    ]);
    const f = await fixtureFrom(dir, { e: file });
    return { ...f, def: edgeDef };
  })();
  return edge;
}
