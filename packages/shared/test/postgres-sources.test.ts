import { describe, expect, test } from "bun:test";
import {
  CreatePostgresSourceRequestSchema,
  POSTGRES_SSL_MODES,
  PostgresConnectionSchema,
  sslModeRank,
  TestPostgresConnectionRequestSchema,
  UpdatePostgresSourceRequestSchema,
} from "../src/index.ts";

const base = { host: "db.example.com", database: "shop", username: "reader" };
const ok = (c: object) => PostgresConnectionSchema.safeParse({ ...base, ...c }).success;

describe("Postgres connection details", () => {
  test("defaults: port 5432, TLS prefer, every schema", () => {
    expect(PostgresConnectionSchema.parse(base)).toEqual({
      ...base,
      port: 5432,
      sslMode: "prefer",
      schemas: [],
    });
  });

  test("one host name or address, never a socket path or list", () => {
    expect(ok({ host: "10.0.0.5" })).toBe(true);
    expect(ok({ host: "::1" })).toBe(true);
    expect(ok({ host: " db " })).toBe(true);
    expect(ok({ host: "/var/run/postgresql" })).toBe(false);
    expect(ok({ host: "@abstract" })).toBe(false);
    expect(ok({ host: "a,b" })).toBe(false);
    expect(ok({ host: "a b" })).toBe(false);
    expect(ok({ host: "a\tb" })).toBe(false);
    expect(ok({ host: "a\u0000" })).toBe(false);
    expect(ok({ host: "" })).toBe(false);
  });

  test("ports 1 to 65535", () => {
    expect(ok({ port: 1 })).toBe(true);
    expect(ok({ port: 65535 })).toBe(true);
    expect(ok({ port: 0 })).toBe(false);
    expect(ok({ port: 65536 })).toBe(false);
    expect(ok({ port: 5432.5 })).toBe(false);
    expect(ok({ port: "5432" })).toBe(false);
  });

  test("TLS modes are a fixed list, ranked by strength", () => {
    for (const m of POSTGRES_SSL_MODES) expect(ok({ sslMode: m })).toBe(true);
    expect(ok({ sslMode: "allow-ish" })).toBe(false);
    expect(sslModeRank("disable")).toBeLessThan(sslModeRank("prefer"));
    expect(sslModeRank("require")).toBeLessThan(sslModeRank("verify-full"));
  });

  test("schemas: names, at most 50", () => {
    expect(ok({ schemas: ["public", "Reporting"] })).toBe(true);
    expect(ok({ schemas: [""] })).toBe(false);
    expect(ok({ schemas: Array.from({ length: 51 }, (_, i) => `s${i}`) })).toBe(false);
  });

  test("no unknown fields, so a password can't hide in the details", () => {
    expect(ok({ password: "x" })).toBe(false);
    expect(ok({ options: "-c x=y" })).toBe(false);
  });
});

describe("Postgres source requests", () => {
  test("creating needs a name and a non-empty password", () => {
    const body = { name: "Shop", connection: base, password: "pw" };
    expect(CreatePostgresSourceRequestSchema.safeParse(body).success).toBe(true);
    expect(CreatePostgresSourceRequestSchema.safeParse({ ...body, password: "" }).success).toBe(
      false,
    );
    expect(CreatePostgresSourceRequestSchema.safeParse({ ...body, name: "a/b" }).success).toBe(
      false,
    );
    expect(CreatePostgresSourceRequestSchema.safeParse({ ...body, name: "a\nb" }).success).toBe(
      false,
    );
    expect(
      CreatePostgresSourceRequestSchema.safeParse({ ...body, name: "x".repeat(101) }).success,
    ).toBe(false);
  });

  test("editing and testing may leave the password out", () => {
    expect(
      UpdatePostgresSourceRequestSchema.safeParse({ name: "Shop", connection: base }).success,
    ).toBe(true);
    expect(TestPostgresConnectionRequestSchema.safeParse({ connection: base }).success).toBe(true);
    expect(
      TestPostgresConnectionRequestSchema.safeParse({ connection: base, sourceId: "nope" }).success,
    ).toBe(false);
  });
});
