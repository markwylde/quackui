import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { MIN_COMPRESS_BYTES, precompressDir } from "../precompress.ts";

let dir: string;
const at = (name: string) => join(dir, name);
const script = (seed: string) => `export const rows = [${`"${seed}", `.repeat(20_000)}];\n`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "precompress-"));
  mkdirSync(at("assets"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("precompressDir", () => {
  test("a large script gets a smaller Brotli and gzip copy that decode to it", () => {
    writeFileSync(at("assets/app.js"), script("duck"));
    expect(precompressDir(dir)).toBe(2);
    const original = readFileSync(at("assets/app.js"));
    expect(original.length).toBeGreaterThan(100_000);
    expect(statSync(at("assets/app.js.br")).size).toBeLessThan(original.length);
    expect(statSync(at("assets/app.js.gz")).size).toBeLessThan(original.length);
    expect(brotliDecompressSync(readFileSync(at("assets/app.js.br")))).toEqual(original);
    expect(gunzipSync(readFileSync(at("assets/app.js.gz")))).toEqual(original);
  });

  test("every text type is compressed, in any directory", () => {
    const names = ["index.html", "assets/a.css", "icon.svg", "assets/a.js.map", "site.webmanifest"];
    for (const name of names) writeFileSync(at(name), "quack ".repeat(1000));
    expect(precompressDir(dir)).toBe(names.length * 2);
    for (const name of names) {
      expect(existsSync(at(`${name}.br`))).toBe(true);
      expect(existsSync(at(`${name}.gz`))).toBe(true);
    }
  });

  test("a file under 1 KB gets no copy", () => {
    writeFileSync(at("index.html"), "a".repeat(MIN_COMPRESS_BYTES - 1));
    expect(precompressDir(dir)).toBe(0);
    expect(existsSync(at("index.html.br"))).toBe(false);
    expect(existsSync(at("index.html.gz"))).toBe(false);
  });

  test("images and fonts get no copy", () => {
    writeFileSync(at("logo.png"), "a".repeat(5000));
    writeFileSync(at("assets/inter.woff2"), "a".repeat(5000));
    expect(precompressDir(dir)).toBe(0);
    expect(existsSync(at("logo.png.br"))).toBe(false);
    expect(existsSync(at("assets/inter.woff2.gz"))).toBe(false);
  });

  test("a .gz or .br beside a file that is not compressed is left alone", () => {
    writeFileSync(at("sample.csv"), "a,b\n".repeat(1000));
    writeFileSync(at("sample.csv.gz"), "download");
    precompressDir(dir);
    expect(readFileSync(at("sample.csv.gz"), "utf8")).toBe("download");
  });

  test("text that does not shrink gets no copy", () => {
    writeFileSync(at("noise.txt"), randomBytes(4096));
    expect(precompressDir(dir)).toBe(0);
    expect(existsSync(at("noise.txt.br"))).toBe(false);
    expect(existsSync(at("noise.txt.gz"))).toBe(false);
  });

  test("a second run leaves the same copies and does not compress them again", () => {
    writeFileSync(at("assets/app.js"), script("duck"));
    precompressDir(dir);
    const first = readFileSync(at("assets/app.js.br"));
    expect(precompressDir(dir)).toBe(2);
    expect(readFileSync(at("assets/app.js.br"))).toEqual(first);
    expect(existsSync(at("assets/app.js.br.gz"))).toBe(false);
    expect(existsSync(at("assets/app.js.gz.br"))).toBe(false);
  });

  test("a changed file's copies are replaced", () => {
    writeFileSync(at("assets/app.js"), script("duck"));
    precompressDir(dir);
    writeFileSync(at("assets/app.js"), script("goose"));
    precompressDir(dir);
    const changed = readFileSync(at("assets/app.js"));
    expect(brotliDecompressSync(readFileSync(at("assets/app.js.br")))).toEqual(changed);
    expect(gunzipSync(readFileSync(at("assets/app.js.gz")))).toEqual(changed);
  });

  test("copies of a file that shrank below 1 KB are removed", () => {
    writeFileSync(at("assets/app.js"), script("duck"));
    precompressDir(dir);
    writeFileSync(at("assets/app.js"), "export {};");
    expect(precompressDir(dir)).toBe(0);
    expect(existsSync(at("assets/app.js.br"))).toBe(false);
    expect(existsSync(at("assets/app.js.gz"))).toBe(false);
  });
});
