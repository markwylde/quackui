import { DuckDBInstance } from "@duckdb/node-api";

export async function query<T = Record<string, unknown>>(file: string, sql: string): Promise<T[]> {
  const db = await DuckDBInstance.create(file, { access_mode: "READ_ONLY" });
  const con = await db.connect();
  try {
    const r = await con.runAndReadAll(sql);
    return r.getRowObjectsJson() as T[];
  } finally {
    con.closeSync();
    db.closeSync();
  }
}

/** md5 over every row of every user table, in primary-key order. */
export async function checksums(file: string): Promise<Record<string, string>> {
  const db = await DuckDBInstance.create(file, { access_mode: "READ_ONLY" });
  const con = await db.connect();
  try {
    const tables = (
      await con.runAndReadAll(
        "SELECT table_name, constraint_column_names AS pk FROM duckdb_constraints() WHERE constraint_type = 'PRIMARY KEY' ORDER BY 1",
      )
    ).getRowObjectsJson() as { table_name: string; pk: string[] }[];
    const out: Record<string, string> = {};
    for (const t of tables) {
      const order = t.pk.join(", ");
      const r = await con.runAndReadAll(
        `SELECT md5(string_agg(CAST(x AS VARCHAR), chr(10) ORDER BY ${order})) AS h FROM ${t.table_name} x`,
      );
      out[t.table_name] = String(r.getRowObjectsJson()[0]?.h);
    }
    return out;
  } finally {
    con.closeSync();
    db.closeSync();
  }
}
