/**
 * Writes a Brotli (`.br`) and a gzip (`.gz`) copy beside each text file of a built UI, for the web
 * server (server.ts) to send to browsers that accept them. Run by the build (vite.config.ts).
 */
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

/** File types worth compressing. Images and fonts are compressed already. */
const COMPRESSIBLE = new Set([
  ".js",
  ".mjs",
  ".css",
  ".html",
  ".svg",
  ".json",
  ".map",
  ".txt",
  ".xml",
  ".webmanifest",
]);

/** Below this a response fits one packet either way. */
export const MIN_COMPRESS_BYTES = 1024;

const ENCODERS: [extension: string, encode: (data: Buffer) => Buffer][] = [
  [
    ".br",
    (data) =>
      brotliCompressSync(data, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
          [constants.BROTLI_PARAM_SIZE_HINT]: data.length,
        },
      }),
  ],
  [".gz", (data) => gzipSync(data, { level: constants.Z_BEST_COMPRESSION })],
];

/**
 * Compresses every eligible file under `dir`, keeping a copy only when it is smaller than the
 * file. A copy beside a file that no longer gets one is removed, so a reused directory holds no
 * stale copies. Returns how many copies were written.
 */
export function precompressDir(dir: string): number {
  let written = 0;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const extension = extname(entry.name).toLowerCase();
    if (ENCODERS.some(([copy]) => copy === extension)) continue;
    // Other files are left alone, and so is any .br/.gz beside them: that is not ours.
    if (!COMPRESSIBLE.has(extension)) continue;
    const path = join(entry.parentPath, entry.name);
    const data = readFileSync(path);
    for (const [copy, encode] of ENCODERS) {
      const encoded = data.length >= MIN_COMPRESS_BYTES ? encode(data) : null;
      if (encoded && encoded.length < data.length) {
        writeFileSync(path + copy, encoded);
        written++;
      } else rmSync(path + copy, { force: true });
    }
  }
  return written;
}
