import { expect, test } from "bun:test";
import { ConfigError, loadConfig } from "../src/config.ts";

test("defaults work with an empty environment", () => {
  const c = loadConfig({});
  expect(c).toMatchObject({
    port: 3000,
    adminEmail: "admin@quackui.local",
    adminPassword: "quackui-admin",
    samplesEnabled: true,
    sampleScale: "medium",
    dataDir: "/data",
    uploadsDir: "/uploads",
    publicUrl: undefined,
  });
  expect(c.adminPassword.length).toBeGreaterThanOrEqual(8);
});

test("empty strings fall back to defaults", () => {
  expect(loadConfig({ QUACKUI_PUBLIC_URL: "", QUACKUI_SAMPLE_SCALE: "" }).sampleScale).toBe(
    "medium",
  );
});

test("parses overrides", () => {
  const c = loadConfig({
    QUACKUI_SAMPLES: "false",
    QUACKUI_SAMPLE_SCALE: "small",
    QUACKUI_PUBLIC_URL: "https://bi.example.com/app",
  });
  expect(c.samplesEnabled).toBe(false);
  expect(c.sampleScale).toBe("small");
  expect(c.publicUrl).toBe("https://bi.example.com");
});

test("invalid values fail fast with a clear message", () => {
  expect(() => loadConfig({ QUACKUI_SAMPLE_SCALE: "huge" })).toThrow(ConfigError);
  expect(() => loadConfig({ QUACKUI_SAMPLE_SCALE: "huge" })).toThrow(/QUACKUI_SAMPLE_SCALE/);
  expect(() => loadConfig({ QUACKUI_ADMIN_PASSWORD: "short" })).toThrow(/QUACKUI_ADMIN_PASSWORD/);
});

test("query limits have defaults and are validated", () => {
  const q = loadConfig({}).query;
  expect(q).toMatchObject({
    timeoutMs: 60_000,
    maxRows: 100_000,
    concurrency: 4,
    queue: 32,
    memoryMb: 1024,
    threads: 2,
    cacheTtlMs: 3_600_000,
  });
  expect(loadConfig({ QUACKUI_QUERY_CACHE_TTL_MIN: "0" }).query.cacheTtlMs).toBe(0);
  expect(() => loadConfig({ QUACKUI_QUERY_CONCURRENCY: "0" })).toThrow(/QUACKUI_QUERY_CONCURRENCY/);
  expect(() => loadConfig({ QUACKUI_QUERY_MEMORY_MB: "10" })).toThrow(/QUACKUI_QUERY_MEMORY_MB/);
});
