import { expect, test } from "bun:test";
import {
  attributeValueFits,
  isNumberFilterValue,
  isNumberText,
  rowValueFits,
} from "../src/index.ts";

test("number strings are the ones results use for numbers", () => {
  for (const v of [
    "9007199254740992",
    "-9007199254740993",
    "10000000000000000",
    "340282366920938463463374607431768211455",
    "12345678901234.5678",
    "12345678901.0000000000",
    "-0.1234567890123456",
    "NaN",
    "Infinity",
    "-Infinity",
  ])
    expect([v, isNumberText(v)]).toEqual([v, true]);
  for (const v of [
    "",
    "5",
    "abc",
    "1e20",
    "123456789012345",
    "0.00000000000000000000001",
    "+9007199254740993",
    "09007199254740993",
    " 9007199254740993",
    "9007199254740993\n",
    "9007199254740993.",
    ".1234567890123456",
    "9,007,199,254,740,993",
    "0x20000000000001",
    "nan",
    9007199254740992,
    null,
  ])
    expect([v, isNumberText(v)]).toEqual([v, false]);
});

test("number filters take finite numbers and number strings; rules and attributes don't", () => {
  expect(isNumberFilterValue(1.5)).toBe(true);
  expect(isNumberFilterValue("9007199254740993")).toBe(true);
  expect(isNumberFilterValue(Number.NaN)).toBe(false);
  expect(isNumberFilterValue(true)).toBe(false);
  expect(rowValueFits("number", "9007199254740993")).toBe(false);
  expect(attributeValueFits("number", "9007199254740993")).toBe(false);
});
