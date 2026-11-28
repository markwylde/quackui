import {
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { join, relative, sep } from "node:path";

export const DUCKDB_EXTENSIONS = [".duckdb", ".ddb", ".db"] as const;

export type Candidate = {
  relativePath: string;
  absolutePath: string;
  sizeBytes: number;
  mtimeMs: number;
};

/** DuckDB files carry the magic "DUCK" at bytes 8..11 (after an 8-byte checksum). */
export function hasDuckDBHeader(path: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const buf = Buffer.alloc(12);
    if (readSync(fd, buf, 0, 12, 0) < 12) return false;
    return buf.toString("latin1", 8, 12) === "DUCK";
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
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

function hasDuckDBExtension(name: string): boolean {
  const lower = name.toLowerCase();
  return DUCKDB_EXTENSIONS.some((e) => lower.endsWith(e));
}

/**
 * Recursively find DuckDB files under `root`. Directory symlinks are not followed; file symlinks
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
      if (!hasDuckDBExtension(e.name) || SKIP_FILE.test(e.name)) continue;
      if (e.isSymbolicLink()) {
        if (!isContained(abs, [root])) continue;
        try {
          if (!statSync(abs).isFile()) continue;
        } catch {
          continue;
        }
      } else if (!e.isFile()) continue;
      if (!hasDuckDBHeader(abs)) continue;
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
