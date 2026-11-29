import { describe, expect, test } from "bun:test";
import {
  ATTRIBUTE_MAX_VALUES,
  attributeValueFits,
  attributeValuesOfClaim,
  CreateAttributeRequestSchema,
  canonicalAttributeValues,
  PutRowRuleRequestSchema,
  UpdateAttributeRequestSchema,
} from "../src/index.ts";

const ID = "00000000-0000-4000-8000-000000000001";

describe("attribute values", () => {
  test("values fit their kind", () => {
    const ok: [Parameters<typeof attributeValueFits>[0], unknown][] = [
      ["text", "UK"],
      ["text", "x".repeat(1000)],
      ["text", "😀"],
      ["number", 0],
      ["number", -5],
      ["number", Number.MAX_SAFE_INTEGER],
      ["date", "2024-02-29"],
      ["boolean", false],
    ];
    for (const [k, v] of ok) expect([k, v, attributeValueFits(k, v)]).toEqual([k, v, true]);
    const bad: [Parameters<typeof attributeValueFits>[0], unknown][] = [
      ["text", ""],
      ["text", 1],
      ["text", "x".repeat(1001)],
      ["text", "a\0b"],
      ["text", "\ud800"],
      ["number", 1.5],
      ["number", "1"],
      ["number", 2 ** 53],
      ["number", Number.NaN],
      ["date", "2024-02-30"],
      ["date", "2024-1-1"],
      ["boolean", "true"],
      ["boolean", null],
    ];
    for (const [k, v] of bad) expect([k, v, attributeValueFits(k, v)]).toEqual([k, v, false]);
  });

  test("order and duplicates don't matter", () => {
    expect(canonicalAttributeValues(["b", "a", "b"])).toEqual(["a", "b"]);
    expect(canonicalAttributeValues([-0, 0])).toEqual([0]);
  });

  test("claims convert in full or not at all", () => {
    expect(attributeValuesOfClaim("text", "UK")).toEqual(["UK"]);
    expect(attributeValuesOfClaim("text", ["b", "a", "b"])).toEqual(["a", "b"]);
    expect(attributeValuesOfClaim("number", ["7", 7, -3])).toEqual([-3, 7]);
    expect(attributeValuesOfClaim("boolean", "true")).toEqual([true]);
    expect(attributeValuesOfClaim("date", "2024-01-31")).toEqual(["2024-01-31"]);
    for (const none of [undefined, null, "", []])
      expect(attributeValuesOfClaim("text", none)).toEqual([]);
    for (const [k, v] of [
      ["text", {}],
      ["text", ["UK", 1]],
      ["text", ["UK", ""]],
      ["text", "a\0"],
      ["number", "1.5"],
      ["number", "007"],
      ["number", "1e3"],
      ["number", " 1"],
      ["number", "9007199254740993"],
      ["number", 9007199254740992],
      ["boolean", 1],
      ["boolean", "yes"],
      ["date", "31/01/2024"],
      ["text", [["UK"]]],
      ["text", Array.from({ length: ATTRIBUTE_MAX_VALUES + 1 }, (_, i) => `v${i}`)],
    ] as const)
      expect([k, v, attributeValuesOfClaim(k, v)]).toEqual([k, v as never, null]);
  });
});

describe("requests", () => {
  test("attribute requests", () => {
    const ok = (v: unknown) => CreateAttributeRequestSchema.safeParse(v).success;
    expect(ok({ name: "Region", kind: "text" })).toBe(true);
    expect(ok({ name: "Region", kind: "text", claim: "https://x/region" })).toBe(true);
    expect(ok({ name: " ", kind: "text" })).toBe(false);
    expect(ok({ name: "x".repeat(101), kind: "text" })).toBe(false);
    expect(ok({ name: "Region", kind: "list" })).toBe(false);
    expect(ok({ name: "Region", kind: "text", claim: "" })).toBe(false);
    // The kind can't change.
    expect(UpdateAttributeRequestSchema.safeParse({ kind: "text" }).success).toBe(false);
  });

  test("a rule condition has values or an attribute, and a rule one form", () => {
    const ok = (v: unknown) => PutRowRuleRequestSchema.safeParse(v).success;
    expect(ok({ conditions: [{ dimension: "d", values: ["x"] }] })).toBe(true);
    expect(ok({ conditions: [{ dimension: "d", attribute: ID }] })).toBe(true);
    expect(ok({ conditions: [{ dimension: "d", attribute: ID, values: ["x"] }] })).toBe(false);
    expect(ok({ conditions: [{ dimension: "d" }] })).toBe(false);
    expect(ok({ conditions: [{ dimension: "d", attribute: "region" }] })).toBe(false);
    expect(ok({ unrestricted: true, conditions: [{ dimension: "d", values: ["x"] }] })).toBe(false);
  });
});
