import type { PostgresConnection } from "@quackui/shared";
import { SQL } from "bun";

const BASE = process.env.TEST_DATABASE_URL;
export const hasPostgres = Boolean(BASE);

export type PgSource = {
  /** Superuser connection to the source database, for seeding and changing it. */
  sql: SQL;
  /** Connection details QuackUI reads it with: a read-only role. */
  connection: PostgresConnection;
  password: string;
  /** Superuser details, for tests that need them. */
  owner: { connection: PostgresConnection; password: string };
  drop: () => Promise<void>;
};

/**
 * A fresh database on the test server, seeded by `seed`, with a role that may only read it.
 * Every name is random, so test files can run side by side.
 */
export async function postgresSource(seed: (sql: SQL) => Promise<void>): Promise<PgSource> {
  if (!BASE) throw new Error("TEST_DATABASE_URL not set (run scripts/test.sh)");
  const admin = new SQL(BASE, { max: 1 });
  const id = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const name = `pgsrc_${id}`;
  const role = `reader_${id}`;
  const password = `pw'\\${id}`;
  await admin.unsafe(`CREATE DATABASE ${name}`);
  const url = new URL(BASE);
  url.pathname = `/${name}`;
  const sql = new SQL(url.toString(), { max: 2 });
  await seed(sql);
  await sql.unsafe(`CREATE ROLE ${role} LOGIN PASSWORD '${password.replaceAll("'", "''")}'`);
  await sql.unsafe(`GRANT CONNECT ON DATABASE ${name} TO ${role}`);
  const schemas: { nspname: string }[] = await sql`
    SELECT nspname FROM pg_namespace
    WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema'`;
  for (const { nspname } of schemas) {
    await sql.unsafe(`GRANT USAGE ON SCHEMA "${nspname}" TO ${role}`);
    await sql.unsafe(`GRANT SELECT ON ALL TABLES IN SCHEMA "${nspname}" TO ${role}`);
  }
  const base = {
    host: url.hostname,
    port: Number(url.port || 5432),
    database: name,
    sslMode: "disable" as const,
    schemas: [],
  };
  return {
    sql,
    connection: { ...base, username: role },
    password,
    owner: {
      connection: { ...base, username: decodeURIComponent(url.username) },
      password: decodeURIComponent(url.password),
    },
    drop: async () => {
      await sql.close();
      await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.unsafe(`DROP ROLE IF EXISTS ${role}`);
      await admin.close();
    },
  };
}

/** A small shop: products, sales with a foreign key, a view, a materialized view, comments. */
export async function seedShop(sql: SQL) {
  await sql.unsafe(`
    CREATE TABLE products (id int PRIMARY KEY, sku text UNIQUE NOT NULL, name text, category text);
    COMMENT ON TABLE products IS 'What we sell';
    COMMENT ON COLUMN products.name IS 'Display name';
    CREATE TABLE sales (
      id int PRIMARY KEY, product_id int REFERENCES products(id), sold_on date,
      sold_at timestamptz, amount numeric(10,2), quantity int, tags text[], extra jsonb
    );
    INSERT INTO products SELECT g, 'SKU' || g, 'Product ' || g, CASE WHEN g % 2 = 0 THEN 'Even' ELSE 'Odd' END
      FROM generate_series(1, 20) g;
    INSERT INTO sales SELECT g, 1 + g % 20, DATE '2025-01-01' + g % 365,
      TIMESTAMPTZ '2025-01-01 23:30:00+00' + make_interval(days => g % 365), (g % 97) + 0.5, g % 7,
      ARRAY['a'], '{"k": 1}'::jsonb
      FROM generate_series(1, 2000) g;
    CREATE VIEW sales_by_product AS
      SELECT product_id, sum(amount) AS total FROM sales GROUP BY product_id;
    CREATE MATERIALIZED VIEW daily AS SELECT sold_on, count(*) AS n FROM sales GROUP BY sold_on;
    CREATE SCHEMA reporting;
    CREATE TABLE reporting.targets (product_id int REFERENCES public.products(id), target int);
    INSERT INTO reporting.targets VALUES (1, 10), (2, 20);
    CREATE TABLE secret_stuff (x int);
  `);
}
