import { expect, test } from "bun:test";
import { charLabel, dialectLine, fromForm, toForm } from "./lib/csv-settings";

test("settings survive the form unchanged, and blanks mean detect", () => {
  const all = {
    delimiter: "\t",
    quote: "'",
    escape: "\\",
    header: false,
    skipRows: 0,
    nullString: "NA",
    decimalSeparator: ",",
    dateFormat: "%d/%m/%Y",
    timestampFormat: "%d/%m/%Y %H:%M",
    encoding: "latin-1",
    allText: true,
  } as const;
  expect(fromForm(toForm(all))).toEqual(all);
  expect(fromForm(toForm({}))).toEqual({});
  expect(fromForm({ ...toForm({}), dateFormat: "  ", skipRows: " " })).toEqual({});
});

test("characters and dialects read plainly", () => {
  expect([charLabel("\t"), charLabel(""), charLabel(" "), charLabel(";")]).toEqual([
    "tab",
    "none",
    "space",
    ";",
  ]);
  expect(dialectLine(null)).toBe("CSV");
  expect(
    dialectLine({
      delimiter: "\t",
      quote: "",
      escape: "",
      newLine: "\n",
      skipRows: 2,
      header: false,
      dateFormat: null,
      timestampFormat: null,
      decimalSeparator: ".",
      nullString: "",
      encoding: "utf-8",
    }),
  ).toBe("CSV · delimiter tab · no header · 2 rows skipped");
});
