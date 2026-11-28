import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";

// Spike (task 1.3): proves @duckdb/node-api works under Bun for what the generator needs.
test("duckdb node-api works under bun", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spike-"));
  const file = join(dir, "spike.duckdb");
  try {
    const inst = await DuckDBInstance.create(file);
    const con = await inst.connect();
    await con.run("CREATE TABLE dim (id INTEGER PRIMARY KEY, name VARCHAR)");
    await con.run(
      "CREATE TABLE fact (id INTEGER, dim_id INTEGER REFERENCES dim(id), amount DOUBLE)",
    );
    await con.run("COMMENT ON TABLE fact IS 'A fact'");
    await con.run("COMMENT ON COLUMN fact.amount IS 'Amount'");
    await con.run("INSERT INTO dim VALUES (1, 'a'), (2, 'b')");
    const app = await con.createAppender("fact");
    for (let i = 0; i < 100_000; i++) {
      app.appendInteger(i);
      app.appendInteger((i % 2) + 1);
      app.appendDouble(i * 0.5);
      app.endRow();
    }
    app.closeSync();
    const r = await con.runAndReadAll("SELECT count(*)::INTEGER AS n, sum(amount) AS s FROM fact");
    expect(r.getRowObjects()[0]).toEqual({ n: 100_000, s: 2_499_975_000 });
    const fk = await con.runAndReadAll(
      "SELECT constraint_type FROM duckdb_constraints() WHERE table_name = 'fact'",
    );
    expect(fk.getRowObjects().map((x) => x.constraint_type)).toContain("FOREIGN KEY");
    const cm = await con.runAndReadAll(
      "SELECT comment FROM duckdb_columns() WHERE table_name='fact' AND column_name='amount'",
    );
    expect(cm.getRowObjects()[0]?.comment).toBe("Amount");
    con.closeSync();
    inst.closeSync();

    const ro = await DuckDBInstance.create(file, { access_mode: "READ_ONLY" });
    const c1 = await ro.connect();
    const c2 = await ro.connect();
    const a = await c1.runAndReadAll("SELECT count(*)::INTEGER AS n FROM fact");
    const b = await c2.runAndReadAll("SELECT count(*)::INTEGER AS n FROM dim");
    expect(a.getRowObjects()[0]?.n).toBe(100_000);
    expect(b.getRowObjects()[0]?.n).toBe(2);
    await expect(c1.run("INSERT INTO dim VALUES (3,'c')")).rejects.toThrow();
    c1.closeSync();
    c2.closeSync();
    ro.closeSync();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
