import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { ensureSamples, GENERATOR_VERSION, isCurrent, readManifest } from "../src/runner.ts";
import { checksums } from "./helpers.ts";

const dirs: string[] = [];
function freshDir() {
  const d = mkdtempSync(join(tmpdir(), "runner-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const T = 120_000;

describe("ensureSamples", () => {
  test(
    "creates both files and a manifest, then leaves them alone",
    async () => {
      const dir = freshDir();
      const first = await ensureSamples({ dir, scale: "small" });
      expect(first.regenerated).toBe(true);
      expect(existsSync(join(dir, "retail.duckdb"))).toBe(true);
      expect(existsSync(join(dir, "web_analytics.duckdb"))).toBe(true);
      expect(readManifest(dir)).toMatchObject({
        generatorVersion: GENERATOR_VERSION,
        scale: "small",
      });
      const mtime = statSync(join(dir, "retail.duckdb")).mtimeMs;

      const second = await ensureSamples({ dir, scale: "small" });
      expect(second.regenerated).toBe(false);
      expect(statSync(join(dir, "retail.duckdb")).mtimeMs).toBe(mtime);
      expect(existsSync(join(dir, ".lock"))).toBe(false);
    },
    T,
  );

  test(
    "generator version or scale change regenerates the whole set",
    async () => {
      const dir = freshDir();
      await ensureSamples({ dir, scale: "small" });
      const m = readManifest(dir);
      writeFileSync(join(dir, ".manifest.json"), JSON.stringify({ ...m, generatorVersion: 0 }));
      expect(isCurrent(dir, "small")).toBeNull();
      expect((await ensureSamples({ dir, scale: "small" })).regenerated).toBe(true);

      writeFileSync(
        join(dir, ".manifest.json"),
        JSON.stringify({ ...readManifest(dir), scale: "medium" }),
      );
      expect((await ensureSamples({ dir, scale: "small" })).regenerated).toBe(true);
      expect(readManifest(dir)?.scale).toBe("small");
    },
    T,
  );

  test(
    "a deleted file triggers regeneration",
    async () => {
      const dir = freshDir();
      await ensureSamples({ dir, scale: "small" });
      rmSync(join(dir, "retail.duckdb"));
      const r = await ensureSamples({ dir, scale: "small" });
      expect(r.regenerated).toBe(true);
      expect(existsSync(join(dir, "retail.duckdb"))).toBe(true);
    },
    T,
  );

  test(
    "generation is deterministic across runs",
    async () => {
      const a = freshDir();
      const b = freshDir();
      await ensureSamples({ dir: a, scale: "small" });
      await ensureSamples({ dir: b, scale: "small" });
      for (const f of ["retail.duckdb", "web_analytics.duckdb"]) {
        const ca = await checksums(join(a, f));
        expect(Object.keys(ca).length).toBeGreaterThan(1);
        expect(ca).toEqual(await checksums(join(b, f)));
      }
    },
    T,
  );

  test(
    "concurrent generators publish one consistent generation",
    async () => {
      const dir = freshDir();
      const [x, y] = await Promise.all([
        ensureSamples({ dir, scale: "small" }),
        ensureSamples({ dir, scale: "small" }),
      ]);
      expect([x.regenerated, y.regenerated].sort()).toEqual([false, true]);
      expect(isCurrent(dir, "small")).not.toBeNull();
      expect(readdirSync(dir).filter((f) => f.includes(".tmp-"))).toEqual([]);
    },
    T,
  );

  test(
    "an interrupted run is cleaned up and completed by the next run",
    async () => {
      const dir = freshDir();
      await expect(
        ensureSamples({
          dir,
          scale: "small",
          beforePublish: () => {
            throw new Error("killed");
          },
        }),
      ).rejects.toThrow("killed");
      expect(readdirSync(dir).some((f) => f.includes(".tmp-"))).toBe(true);
      expect(readManifest(dir)).toBeNull();

      // Simulate a crashed process that left its lock behind.
      writeFileSync(
        join(dir, ".lock"),
        JSON.stringify({ pid: 999_999, host: hostname(), startedAt: Date.now() }),
      );
      const r = await ensureSamples({ dir, scale: "small", lockWaitMs: 5_000 });
      expect(r.regenerated).toBe(true);
      expect(readdirSync(dir).filter((f) => f.includes(".tmp-"))).toEqual([]);
      expect(isCurrent(dir, "small")).not.toBeNull();
    },
    T,
  );

  test(
    "a live lock held elsewhere makes a second generator give up after waiting",
    async () => {
      const dir = freshDir();
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, ".lock"),
        JSON.stringify({ pid: process.pid, host: hostname(), startedAt: Date.now() }),
      );
      await expect(ensureSamples({ dir, scale: "small", lockWaitMs: 1_000 })).rejects.toThrow(
        /Another sample generator/,
      );
      expect(JSON.parse(readFileSync(join(dir, ".lock"), "utf8")).pid).toBe(process.pid);
    },
    T,
  );

  test(
    "external locking ignores a lock left by a restarted container (other host, reused pid)",
    async () => {
      const dir = freshDir();
      writeFileSync(
        join(dir, ".lock"),
        JSON.stringify({ pid: 1, host: "old-container-id", startedAt: Date.now() }),
      );
      writeFileSync(join(dir, "retail.duckdb.tmp-1-abc"), "half-written");
      const r = await ensureSamples({ dir, scale: "small", lock: "external" });
      expect(r.regenerated).toBe(true);
      expect(readdirSync(dir).filter((f) => f.includes(".tmp-") || f === ".lock")).toEqual([]);
    },
    T,
  );

  test("a symlinked samples directory is refused and its target left untouched", async () => {
    const outside = freshDir();
    writeFileSync(join(outside, "sentinel.txt"), "keep me");
    writeFileSync(join(outside, "notes.duckdb.tmp-1-abc"), "not ours");
    const parent = freshDir();
    const link = join(parent, "samples");
    symlinkSync(outside, link);
    for (const lock of ["file", "external"] as const) {
      await expect(ensureSamples({ dir: link, scale: "small", lock })).rejects.toThrow(
        /symbolic link/,
      );
    }
    expect(readdirSync(outside).sort()).toEqual(["notes.duckdb.tmp-1-abc", "sentinel.txt"]);
  });
});
