import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { generateRetail } from "./retail.ts";
import { SCALES, type Scale } from "./scale.ts";
import { generateWebAnalytics } from "./web-analytics.ts";

export const GENERATOR_VERSION = 2;
export const SEED = "quackui-samples-v1";
export const SAMPLE_FILES = ["retail.duckdb", "web_analytics.duckdb"] as const;
const MANIFEST = ".manifest.json";
const LOCK = ".lock";
const STALE_LOCK_MS = 30 * 60 * 1000;

export type Manifest = {
  generatorVersion: number;
  scale: Scale;
  seed: string;
  files: Record<string, number>;
};

export type EnsureOptions = {
  dir: string;
  scale: Scale;
  /**
   * `file` (default): coordinate through a `.lock` file in `dir` (CLI, tests).
   * `external`: the caller already holds a process-owned lock (the API uses a Postgres advisory
   * lock, released if the process dies), so any `.lock` left by an interrupted run is ignored.
   */
  lock?: "file" | "external";
  /** How long to wait for another generator's file lock before giving up. */
  lockWaitMs?: number;
  /** Test hook: called between writing temporary files and publishing them. */
  beforePublish?: () => void | Promise<void>;
  log?: (msg: string) => void;
};

export type EnsureResult = { regenerated: boolean; manifest: Manifest };

export function readManifest(dir: string): Manifest | null {
  try {
    return JSON.parse(readFileSync(join(dir, MANIFEST), "utf8")) as Manifest;
  } catch {
    return null;
  }
}

export function isCurrent(dir: string, scale: Scale): Manifest | null {
  const m = readManifest(dir);
  if (!m || m.generatorVersion !== GENERATOR_VERSION || m.scale !== scale || m.seed !== SEED)
    return null;
  for (const f of SAMPLE_FILES) {
    const size = m.files[f];
    const path = join(dir, f);
    if (size === undefined || !existsSync(path) || statSync(path).size !== size) return null;
  }
  return m;
}

type LockInfo = { pid: number; host: string; startedAt: number };

function lockIsStale(info: LockInfo | null): boolean {
  if (!info) return true;
  if (Date.now() - info.startedAt > STALE_LOCK_MS) return true;
  if (info.host === hostname()) {
    try {
      process.kill(info.pid, 0);
      return false;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === "ESRCH";
    }
  }
  return false;
}

function tryLock(dir: string): boolean {
  const path = join(dir, LOCK);
  try {
    const fd = openSync(path, "wx");
    writeFileSync(
      fd,
      JSON.stringify({
        pid: process.pid,
        host: hostname(),
        startedAt: Date.now(),
      } satisfies LockInfo),
    );
    closeSync(fd);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    let info: LockInfo | null = null;
    try {
      info = JSON.parse(readFileSync(path, "utf8")) as LockInfo;
    } catch {
      // Unreadable or half-written lock: treat as stale only if it is old.
      try {
        if (Date.now() - statSync(path).mtimeMs < 5_000) return false;
      } catch {
        return false;
      }
    }
    if (lockIsStale(info)) {
      rmSync(path, { force: true });
      return tryLock(dir);
    }
    return false;
  }
}

async function acquireLock(dir: string, waitMs: number): Promise<void> {
  const deadline = Date.now() + waitMs;
  while (!tryLock(dir)) {
    if (Date.now() > deadline) throw new Error(`Another sample generator holds ${join(dir, LOCK)}`);
    await Bun.sleep(500);
  }
}

function removeLeftovers(dir: string) {
  for (const f of readdirSync(dir)) {
    if (/\.tmp-[\w-]+(\.wal)?$/.test(f)) rmSync(join(dir, f), { force: true });
  }
}

async function generateInto(
  dir: string,
  runId: string,
  scale: Scale,
): Promise<Record<string, string>> {
  const params = SCALES[scale];
  const tmp = Object.fromEntries(
    SAMPLE_FILES.map((f) => [f, join(dir, `${f}.tmp-${runId}`)]),
  ) as Record<(typeof SAMPLE_FILES)[number], string>;

  const retailDb = await DuckDBInstance.create(tmp["retail.duckdb"]);
  const retailCon = await retailDb.connect();
  const ctx = await generateRetail(retailCon, SEED, params);
  await retailCon.run("CHECKPOINT");
  retailCon.closeSync();
  retailDb.closeSync();

  const webDb = await DuckDBInstance.create(tmp["web_analytics.duckdb"]);
  const webCon = await webDb.connect();
  await generateWebAnalytics(webCon, SEED, params, ctx);
  await webCon.run("CHECKPOINT");
  webCon.closeSync();
  webDb.closeSync();
  return tmp;
}

/**
 * Make sure a complete, current sample set exists in `dir`. Regenerates the whole set when the
 * manifest is missing, stale or does not match the files on disk. Safe against concurrent callers
 * (lock file) and interruption (temporary files, manifest written last).
 */
export async function ensureSamples(opts: EnsureOptions): Promise<EnsureResult> {
  const { dir, scale } = opts;
  const log = opts.log ?? (() => {});
  mkdirSync(dir, { recursive: true });
  // Never follow a symlinked samples root: generation and cleanup must stay inside `dir`.
  if (lstatSync(dir).isSymbolicLink()) {
    throw new Error(`Refusing to use ${dir}: it is a symbolic link`);
  }

  const existing = isCurrent(dir, scale);
  if (existing) return { regenerated: false, manifest: existing };

  const external = opts.lock === "external";
  if (external) rmSync(join(dir, LOCK), { force: true });
  else await acquireLock(dir, opts.lockWaitMs ?? 120_000);
  try {
    // Another generator may have finished while we waited.
    const now = isCurrent(dir, scale);
    if (now) return { regenerated: false, manifest: now };

    removeLeftovers(dir);
    const runId = `${process.pid}-${Date.now().toString(36)}`;
    log(`generating ${scale} samples in ${dir}`);
    const tmp = await generateInto(dir, runId, scale);
    await opts.beforePublish?.();

    // Publish: drop the manifest first so a crash mid-publish forces full regeneration.
    rmSync(join(dir, MANIFEST), { force: true });
    const files: Record<string, number> = {};
    for (const f of SAMPLE_FILES) {
      const target = join(dir, f);
      rmSync(`${target}.wal`, { force: true });
      renameSync(tmp[f] as string, target);
      files[f] = statSync(target).size;
    }
    const manifest: Manifest = { generatorVersion: GENERATOR_VERSION, scale, seed: SEED, files };
    const mtmp = join(dir, `${MANIFEST}.tmp-${runId}`);
    writeFileSync(mtmp, `${JSON.stringify(manifest, null, 2)}\n`);
    renameSync(mtmp, join(dir, MANIFEST));
    return { regenerated: true, manifest };
  } finally {
    if (!external) rmSync(join(dir, LOCK), { force: true });
  }
}
