import { describe, expect, test } from "bun:test";
import {
  CANONICAL_ORIGIN_RE,
  CreateEmbedAppRequestSchema,
  canonicalOrigin,
  EmbedClaimsSchema,
} from "../src/index.ts";

describe("canonicalOrigin", () => {
  test("canonical form: lower case, default port dropped, trailing slash allowed", () => {
    expect(canonicalOrigin("HTTPS://Portal.Example.com:443")).toBe("https://portal.example.com");
    expect(canonicalOrigin("https://portal.example.com/")).toBe("https://portal.example.com");
    expect(canonicalOrigin("https://portal.example.com:8443")).toBe(
      "https://portal.example.com:8443",
    );
  });

  test("international names become punycode", () => {
    expect(canonicalOrigin("https://bücher.example")).toBe("https://xn--bcher-kva.example");
  });

  test("http only for the local machine", () => {
    expect(canonicalOrigin("http://portal.example.com")).toBeNull();
    expect(canonicalOrigin("http://localhost:5173")).toBe("http://localhost:5173");
    expect(canonicalOrigin("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
    expect(canonicalOrigin("http://[::1]:3000")).toBe("http://[::1]:3000");
    expect(canonicalOrigin("https://[::1]")).toBe("https://[::1]");
  });

  test.each([
    "https://portal.example.com/app",
    "https://portal.example.com?x=1",
    "https://portal.example.com#a",
    "https://user:pw@portal.example.com",
    "https://*.example.com",
    "*",
    "'self'",
    "https://a.com https://b.com",
    "https://a.com;script-src *",
    "ftp://a.com",
    "portal.example.com",
    "",
    "javascript:alert(1)",
  ])("refuses %p", (v) => {
    expect(canonicalOrigin(v)).toBeNull();
  });

  test("every accepted origin is safe in a header", () => {
    for (const v of ["https://A.b", "http://localhost", "https://[::1]:1"])
      expect(CANONICAL_ORIGIN_RE.test(canonicalOrigin(v) ?? "")).toBe(true);
  });
});

describe("CreateEmbedAppRequestSchema", () => {
  const group = "11111111-1111-4111-8111-111111111111";
  test("dedupes and sorts origins, dedupes groups", () => {
    const r = CreateEmbedAppRequestSchema.parse({
      name: " Portal ",
      origins: ["https://b.example", "HTTPS://b.example", "https://a.example"],
      groupIds: [group, group.toUpperCase()],
    });
    expect(r).toEqual({
      name: "Portal",
      origins: ["https://a.example", "https://b.example"],
      groupIds: [group],
    });
  });

  test("needs an origin and a group", () => {
    expect(
      CreateEmbedAppRequestSchema.safeParse({ name: "P", origins: [], groupIds: [group] }).success,
    ).toBe(false);
    expect(
      CreateEmbedAppRequestSchema.safeParse({
        name: "P",
        origins: ["https://a.example"],
        groupIds: [],
      }).success,
    ).toBe(false);
  });

  test("refuses a bad origin", () => {
    expect(
      CreateEmbedAppRequestSchema.safeParse({
        name: "P",
        origins: ["https://a.example/path"],
        groupIds: [group],
      }).success,
    ).toBe(false);
  });
});

describe("EmbedClaimsSchema", () => {
  const base = {
    iss: "11111111-1111-4111-8111-111111111111",
    report: "22222222-2222-4222-8222-222222222222",
    group: "33333333-3333-4333-8333-333333333333",
    sub: "user-42",
    iat: 1,
    exp: 2,
  };
  test("accepts claims with attributes and ignores others", () => {
    const r = EmbedClaimsSchema.parse({ ...base, attributes: { Region: ["UK"] }, extra: 1 });
    expect(r.attributes).toEqual({ Region: ["UK"] });
  });
  test("refuses an empty or long sub and fractional times", () => {
    expect(EmbedClaimsSchema.safeParse({ ...base, sub: "" }).success).toBe(false);
    expect(EmbedClaimsSchema.safeParse({ ...base, sub: "x".repeat(201) }).success).toBe(false);
    expect(EmbedClaimsSchema.safeParse({ ...base, iat: 1.5 }).success).toBe(false);
  });
  test("refuses over 1,000 values of an attribute", () => {
    const many = Array.from({ length: 1001 }, (_, i) => i);
    expect(EmbedClaimsSchema.safeParse({ ...base, attributes: { N: many } }).success).toBe(false);
  });
});
