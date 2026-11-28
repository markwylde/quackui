import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { SQL } from "bun";
import { ensureBootstrapAdmin } from "../src/auth/bootstrap.ts";
import { loadConfig } from "../src/config.ts";
import { loadMigrations, migrate } from "../src/migrate.ts";
import { freshDatabase, hasDb } from "./harness.ts";

describe.skipIf(!hasDb)("migrations and bootstrap", () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  let sql: SQL;
  beforeAll(async () => {
    db = await freshDatabase();
    sql = db.sql;
  });
  afterAll(() => db.drop());

  test("concurrent runners apply each migration exactly once", async () => {
    const results = await Promise.all([migrate(sql), migrate(sql), migrate(sql)]);
    const all = results.flat();
    expect(all.sort()).toEqual(
      loadMigrations()
        .map((m) => m.name)
        .sort(),
    );
    const rows = await sql`SELECT name FROM schema_migrations`;
    expect(rows.length).toBe(loadMigrations().length);
  });

  test("rerunning applies nothing", async () => {
    expect(await migrate(sql)).toEqual([]);
  });

  test("bootstrap admin is created once and never modified", async () => {
    await ensureBootstrapAdmin(sql, loadConfig({}));
    const [u] = await sql`SELECT email, role, must_change_password FROM users`;
    expect(u).toEqual({ email: "admin@quackui.local", role: "admin", must_change_password: true });

    await ensureBootstrapAdmin(
      sql,
      loadConfig({ QUACKUI_ADMIN_EMAIL: "other@x.io", QUACKUI_ADMIN_PASSWORD: "different-pass" }),
    );
    const rows = await sql`SELECT email, password_hash FROM users`;
    expect(rows.length).toBe(1);
    expect(await Bun.password.verify("quackui-admin", rows[0].password_hash)).toBe(true);
  });

  test("custom bootstrap password does not force a change prompt", async () => {
    const other = await freshDatabase();
    try {
      await migrate(other.sql);
      await ensureBootstrapAdmin(
        other.sql,
        loadConfig({ QUACKUI_ADMIN_PASSWORD: "a-strong-secret" }),
      );
      const [u] = await other.sql`SELECT must_change_password FROM users`;
      expect(u.must_change_password).toBe(false);
    } finally {
      await other.drop();
    }
  });
});
