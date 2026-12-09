import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { join, relative, sep } from "node:path";
import type { SourceFormat } from "@quackui/shared";

export type { SourceFormat };
/** The formats a file can have; a Postgres source is not a file. */
export type FileFormat = Exclude<SourceFormat, "postgres">;

/** File extensions of each format; the first is the one appended to names that have none. */
export const SOURCE_EXTENSIONS = {
  duckdb: [".duckdb", ".ddb", ".db"],
  parquet: [".parquet"],
  csv: [".csv", ".tsv"],
} as const;

export type Candidate = {
  relativePath: string;
  absolutePath: string;
  sizeBytes: number;
  mtimeMs: number;
};

/**
 * What a file's contents say it is. DuckDB files carry "DUCK" at bytes 8..11 (after an 8-byte
 * checksum); Parquet files start and end with "PAR1", so one still being written doesn't count.
 */
export function detectFormat(path: string): Exclude<FileFormat, "csv"> | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const head = Buffer.alloc(12);
    if (readSync(fd, head, 0, 12, 0) < 12) return null;
    // The magic is followed by the storage version, a small little-endian integer; text isn't.
    if (head.toString("latin1", 8, 12) === "DUCK") {
      const version = Buffer.alloc(8);
      if (readSync(fd, version, 0, 8, 12) === 8 && version.readBigUInt64LE() < 65_536n)
        return "duckdb";
      return null;
    }
    if (head.toString("latin1", 0, 4) !== "PAR1") return null;
    const tail = Buffer.alloc(4);
    if (readSync(fd, tail, 0, 4, fstatSync(fd).size - 4) < 4) return null;
    return tail.toString("latin1") === "PAR1" ? "parquet" : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The format a file name claims, by extension. */
export function formatOfName(name: string): FileFormat | null {
  const lower = name.toLowerCase();
  for (const format of ["duckdb", "parquet", "csv"] as const)
    if (SOURCE_EXTENSIONS[format].some((e) => lower.endsWith(e))) return format;
  return null;
}

/**
 * What a file is: DuckDB or Parquet by its contents, otherwise CSV when `name` says so. CSV has no
 * marker, so a file named `.csv` that holds Parquet is Parquet, not CSV.
 */
export function fileFormat(path: string, name: string): FileFormat | null {
  return detectFormat(path) ?? (formatOfName(name) === "csv" ? "csv" : null);
}

/** True when `path` (after resolving every symlink) lies inside one of `roots`. */
export function isContained(path: string, roots: string[]): boolean {
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    return false;
  }
  return roots.some((root) => {
    let r: string;
    try {
      r = realpathSync(root);
    } catch {
      return false;
    }
    return real === r || real.startsWith(r.endsWith(sep) ? r : r + sep);
  });
}

const SKIP_FILE = /(\.tmp-[\w-]+(\.wal)?|\.wal)$/;

/**
 * Recursively find DuckDB, Parquet and CSV files under `root`. Directory symlinks are not followed; file symlinks
 * are accepted only when they resolve inside `root`. Hidden entries and temp/WAL files are skipped.
 */
export function discover(root: string, opts: { maxFiles?: number } = {}): Candidate[] {
  const max = opts.maxFiles ?? 10_000;
  const out: Candidate[] = [];
  const walk = (dir: string) => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (out.length >= max) return;
      if (e.name.startsWith(".")) continue;
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        walk(abs);
        continue;
      }
      const format = formatOfName(e.name);
      if (!format || SKIP_FILE.test(e.name)) continue;
      if (e.isSymbolicLink()) {
        if (!isContained(abs, [root])) continue;
        try {
          if (!statSync(abs).isFile()) continue;
        } catch {
          continue;
        }
      } else if (!e.isFile()) continue;
      if (fileFormat(abs, e.name) !== format) continue;
      const st = statSync(abs);
      out.push({
        relativePath: relative(root, abs).split(sep).join("/"),
        absolutePath: abs,
        sizeBytes: st.size,
        mtimeMs: Math.floor(st.mtimeMs),
      });
    }
  };
  try {
    if (!lstatSync(root).isDirectory()) return out;
  } catch {
    return out;
  }
  walk(root);
  return out;
}
