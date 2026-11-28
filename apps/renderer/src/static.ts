import { realpathSync } from "node:fs";
import { join } from "node:path";

export const RENDER_PAGE = "/render.html";

/**
 * The bundled web build, indexed once: only files that exist under `dir` can ever be served, so a
 * crafted path cannot reach anything else on disk.
 */
export class StaticFiles {
  readonly #files = new Map<string, string>();

  constructor(readonly dir: string) {
    let root: string;
    try {
      root = realpathSync(dir);
    } catch {
      return;
    }
    for (const rel of new Bun.Glob("**/*").scanSync({ cwd: root, onlyFiles: true, dot: false })) {
      const abs = join(root, rel);
      // Skip symlinks that leave the build directory.
      try {
        if (!realpathSync(abs).startsWith(`${root}/`)) continue;
      } catch {
        continue;
      }
      this.#files.set(`/${rel.split("\\").join("/")}`, abs);
    }
  }

  get size(): number {
    return this.#files.size;
  }

  has(pathname: string): boolean {
    return this.lookup(pathname) !== null;
  }

  lookup(pathname: string): string | null {
    const direct = this.#files.get(pathname);
    if (direct) return direct;
    try {
      return this.#files.get(decodeURIComponent(pathname)) ?? null;
    } catch {
      return null;
    }
  }
}
