import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { tableKey } from "@quackui/shared";
import { fingerprint } from "../src/fingerprint.ts";
import { openSources } from "../src/open.ts";
import {
  hasPostgresExtension,
  loadPostgres,
  PostgresError,
  PostgresSupportMissing,
  postgresCategory,
  postgresDsn,
  scrub,
} from "../src/postgres.ts";
import {
  introspectPostgres,
  postgresStructure,
  probePostgres,
  UnknownSchemas,
} from "../src/postgres-introspect.ts";
import { hasPostgres, type PgSource, postgresSource, seedShop } from "./pg-fixture.ts";

const run = hasPostgres && hasPostgresExtension();
const TIMEOUT = 30_000;

describe("postgresDsn", () => {
  const conn = {
    host: "db.example",
    port: 5433,
    database: "shop",
    username: "o'brien",
    sslMode: "verify-full" as const,
    schemas: [],
  };

  test("quotes values and fixes the session to read-only, UTC and bounded", () => {
    const dsn = postgresDsn(conn, `a'b\\c d`, 1500);
    expect(dsn).toContain("host='db.example'");
    expect(dsn).toContain("port=5433");
    expect(dsn).toContain("user='o\\'brien'");
    expect(dsn).toContain("password='a\\'b\\\\c d'");
    expect(dsn).toContain("sslmode=verify-full");
    expect(dsn).toContain("connect_timeout=10");
    expect(dsn).toContain("passfile=/dev/null");
    expect(dsn).toContain(
      "options='-c default_transaction_read_only=on -c statement_timeout=1500 -c TimeZone=UTC'",
    );
  });

  test("refuses socket paths, host lists and an empty password", () => {
    expect(() => postgresDsn({ ...conn, host: "/var/run/postgresql" }, "x", 1)).toThrow();
    expect(() => postgresDsn({ ...conn, host: "a,b" }, "x", 1)).toThrow();
    // A run's sessions are tagged so a cancel can find them; the tag can't smuggle options.
    expect(postgresDsn(conn, "x", 1, "abc123")).toContain("application_name=quackui-abc123 ");
    expect(() => postgresDsn(conn, "x", 1, "a b")).toThrow();
    expect(() => postgresDsn(conn, "x", 1, "a'")).toThrow();
    expect(() => postgresDsn({ ...conn, host: "a b" }, "x", 1)).toThrow();
    expect(() => postgresDsn(conn, "", 1)).toThrow();
  });
});

describe("error categories", () => {
  test("a quoted connection string doesn't decide the category", () => {
    const at = "IO Error: Unable to connect to Postgres at host='db' sslmode='prefer' user='x'";
    expect(postgresCategory(new Error(`${at}: FATAL:  role "x" does not exist`))).toBe(
      "auth_failed",
    );
    expect(postgresCategory(new Error(`${at}: FATAL:  sorry, too many clients already`))).toBe(
      "unavailable",
    );
    expect(postgresCategory(new Error(`${at}: SSL error: certificate verify failed`))).toBe(
      "tls_failed",
    );
  });

  test("raw messages map to categories and never survive", () => {
    const raw = (m: string) =>
      new Error(`IO Error: Unable to connect to Postgres at "host=x password=SECRET": ${m}`);
    expect(postgresCategory(raw('could not translate host name "x" to address'))).toBe(
      "host_not_found",
    );
    expect(postgresCategory(raw("FATAL:  password authentication failed for user"))).toBe(
      "auth_failed",
    );
    expect(postgresCategory(raw('FATAL:  database "nope" does not exist'))).toBe(
      "database_not_found",
    );
    expect(postgresCategory(raw("Connection refused"))).toBe("connection_refused");
    expect(postgresCategory(new Error("canceling statement due to statement timeout"))).toBe(
      "statement_timeout",
    );
    expect(postgresCategory(new Error("something else"))).toBe("unavailable");
  });

  test("scrub removes any spelling of the password", () => {
    expect(scrub("boom a'b\\c", ["a'b\\c"])).not.toContain("a'b");
    expect(scrub("boom a\\'b\\\\c", ["a'b\\c"])).not.toContain("a\\'b");
    expect(scrub("host=x dbname=y", [])).not.toContain("host=");
    expect(scrub("fine", ["secret"])).toBe("fine");
  });
});

describe.skipIf(!run)("Postgres sources", () => {
  let pg: PgSource;
  const target = (over: Partial<PgSource["connection"]> = {}, password?: string) => ({
    connection: { ...pg.connection, ...over },
    password: password ?? pg.password,
    timeoutMs: TIMEOUT,
  });

  beforeAll(async () => {
    pg = await postgresSource(seedShop);
    await pg.sql.unsafe(`REVOKE SELECT ON secret_stuff FROM ${pg.connection.username}`);
  });
  afterAll(async () => {
    await pg?.drop();
  });

  test("catalog: tables, views, materialized views, keys and comments", async () => {
    const { catalog, stats } = await introspectPostgres(target());
    const names = catalog.tables.map((t) => `${t.schema}.${t.name}`).sort();
    expect(names).toEqual([
      "public.daily",
      "public.products",
      "public.sales",
      "public.sales_by_product",
      "reporting.targets",
    ]);
    const products = catalog.tables.find((t) => t.name === "products");
    expect(products?.comment).toBe("What we sell");
    expect(products?.primaryKey).toEqual(["id"]);
    expect(products?.uniqueKeys).toEqual([["sku"]]);
    expect(products?.columns.find((c) => c.name === "name")?.comment).toBe("Display name");
    expect(products?.rowCount).toBe(20);
    const sales = catalog.tables.find((t) => t.name === "sales");
    expect(sales?.foreignKeys).toEqual([
      { columns: ["product_id"], refSchema: "public", refTable: "products", refColumns: ["id"] },
    ]);
    expect(sales?.rowCount).toBe(2000);
    // Arrays can't be modelled; the table's other columns can.
    expect(sales?.columns.find((c) => c.name === "tags")?.supported).toBe(false);
    expect(sales?.columns.find((c) => c.name === "amount")?.supported).toBe(true);
    expect(catalog.tables.find((t) => t.name === "daily")?.columns.map((c) => c.name)).toEqual([
      "sold_on",
      "n",
    ]);
    const targets = catalog.tables.find((t) => t.name === "targets");
    expect(targets?.foreignKeys[0]?.refSchema).toBe("public");
    // Every row was read: statistics are exact, and uniqueness can be checked.
    expect(stats.sampled).toBe(false);
    expect(stats.columns[tableKey("public", "products")]?.id?.unique).toBe(true);
  });

  test("schema selection keeps real schema names and drops keys to other schemas", async () => {
    const { catalog } = await introspectPostgres(target({ schemas: ["reporting"] }));
    expect(catalog.tables.map((t) => `${t.schema}.${t.name}`)).toEqual(["reporting.targets"]);
    expect(catalog.tables[0]?.foreignKeys).toEqual([]);
  });

  test("an unknown schema is refused by name", async () => {
    await expect(probePostgres(target({ schemas: ["nope"] }))).rejects.toBeInstanceOf(
      UnknownSchemas,
    );
  });

  test("probe counts readable relations", async () => {
    expect(await probePostgres(target())).toBe(5);
  });

  test("sampled statistics never claim uniqueness, and large counts use the estimate", async () => {
    await pg.sql.unsafe("ANALYZE");
    const { catalog, stats } = await introspectPostgres(target(), {
      sampleRows: 100,
      exactCountMaxRows: 500,
    });
    expect(stats.sampled).toBe(true);
    const sales = stats.columns[tableKey("public", "sales")];
    // Declared primary key: unique. Undeclared column unique within the sample: not claimed.
    expect(sales?.id?.unique).toBe(true);
    expect(sales?.sold_at?.unique).toBeUndefined();
    const count = catalog.tables.find((t) => t.name === "sales")?.rowCount ?? 0;
    expect(count).toBeGreaterThan(500);
  });

  test("fingerprint ignores data and follows structure", async () => {
    const before = fingerprint(await postgresStructure(target()));
    await pg.sql.unsafe("INSERT INTO products VALUES (99, 'SKU99', 'Late', 'Odd')");
    expect(fingerprint(await postgresStructure(target()))).toBe(before);
    await pg.sql.unsafe("ALTER TABLE products ADD COLUMN colour text");
    expect(fingerprint(await postgresStructure(target()))).not.toBe(before);
    await pg.sql.unsafe(
      "ALTER TABLE products DROP COLUMN colour; DELETE FROM products WHERE id = 99",
    );
  });

  test("the sealed instance refuses writes, other attachments, and runs in UTC", async () => {
    const db = await DuckDBInstance.create(":memory:", {
      autoload_known_extensions: "false",
      autoinstall_known_extensions: "false",
    });
    const con = await db.connect();
    try {
      // Even the database's owner can't write through QuackUI.
      await openSources(con, [{ kind: "postgres", alias: "pg", ...pg.owner, timeoutMs: TIMEOUT }]);
      await expect(con.run("CREATE TABLE pg.public.x (a int)")).rejects.toThrow();
      await expect(
        con.run("INSERT INTO pg.public.products VALUES (100, 'X', 'X', 'X')"),
      ).rejects.toThrow();
      await expect(
        con.run("SELECT * FROM postgres_execute('pg', 'CREATE TABLE y (a int)')"),
      ).rejects.toThrow(/read-only/);
      await expect(
        con.run(
          `ATTACH '${postgresDsn(pg.owner.connection, pg.owner.password, 1000).replaceAll("'", "''")}' AS other (TYPE postgres)`,
        ),
      ).rejects.toThrow();
      const tz = await con.runAndReadAll(
        "SELECT * FROM postgres_query('pg', 'SELECT current_setting(''TimeZone'') AS tz')",
      );
      expect(tz.getRowObjectsJson()[0]?.tz).toBe("UTC");
      const rows: { n: number }[] =
        await pg.sql`SELECT count(*)::int AS n FROM pg_tables WHERE tablename IN ('x', 'y')`;
      expect(rows[0]?.n).toBe(0);
    } finally {
      con.closeSync();
      db.closeSync();
    }
  });

  test("the server stops statements past the timeout", async () => {
    const db = await DuckDBInstance.create(":memory:");
    const con = await db.connect();
    try {
      await openSources(con, [{ kind: "postgres", alias: "pg", ...target(), timeoutMs: 300 }]);
      const err = await con.run("SELECT * FROM postgres_query('pg', 'SELECT pg_sleep(5)')").then(
        () => null,
        (e) => e,
      );
      expect(postgresCategory(err)).toBe("statement_timeout");
    } finally {
      con.closeSync();
      db.closeSync();
    }
  });

  test("partitioned tables show once, without their partitions; uuid and enum columns are read", async () => {
    await pg.sql.unsafe(`
      CREATE TYPE mood AS ENUM ('happy', 'sad');
      CREATE TABLE events (id uuid NOT NULL, at date NOT NULL, feeling mood) PARTITION BY RANGE (at);
      CREATE TABLE events_2025 PARTITION OF events FOR VALUES FROM ('2025-01-01') TO ('2026-01-01');
      INSERT INTO events VALUES (gen_random_uuid(), '2025-03-01', 'happy');
      GRANT SELECT ON events, events_2025 TO ${pg.connection.username}`);
    try {
      const { catalog } = await introspectPostgres(target());
      const names = catalog.tables.map((t) => t.name);
      expect(names).toContain("events");
      expect(names).not.toContain("events_2025");
      const events = catalog.tables.find((t) => t.name === "events");
      expect(events?.rowCount).toBe(1);
      for (const c of ["id", "feeling"])
        expect(events?.columns.find((x) => x.name === c)).toBeTruthy();
    } finally {
      await pg.sql.unsafe("DROP TABLE events; DROP TYPE mood");
    }
  });

  test("connection failures report categories without the password", async () => {
    const wrong = `wr'o\\ng-${crypto.randomUUID()}`;
    const err = await probePostgres(target({}, wrong)).then(
      () => null,
      (e) => e,
    );
    expect(err).toBeInstanceOf(PostgresError);
    expect((err as PostgresError).category).toBe("auth_failed");
    expect(String((err as Error).message)).not.toContain(wrong.slice(0, 6));
    const host = await probePostgres(target({ host: "no-such-host.invalid" })).then(
      () => null,
      (e) => e,
    );
    expect((host as PostgresError).category).toBe("host_not_found");
    expect(String((host as Error).message)).not.toContain("password");
    const db = await probePostgres(target({ database: "nope_db" })).then(
      () => null,
      (e) => e,
    );
    expect((db as PostgresError).category).toBe("database_not_found");
  });
});

test("a missing extension is a clear error, never a download", async () => {
  const db = await DuckDBInstance.create(":memory:");
  const con = await db.connect();
  try {
    const empty = `/tmp/quackui-no-extensions-${crypto.randomUUID()}`;
    await expect(loadPostgres(con, empty)).rejects.toBeInstanceOf(PostgresSupportMissing);
    expect(postgresCategory(new PostgresSupportMissing())).toBe("support_missing");
  } finally {
    con.closeSync();
    db.closeSync();
  }
});
