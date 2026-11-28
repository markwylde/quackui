import { timingSafeEqual } from "node:crypto";

export const DEFAULT_TOKEN_FILE = "/run/quackui-renderer/token";

export type TokenSource = { env?: string | undefined; file: string };

/**
 * The shared token, read per request so the renderer may start before the API writes the file.
 * `QUACKUI_RENDERER_TOKEN` wins when set; otherwise the token file. Null while neither exists.
 */
export async function readToken(source: TokenSource): Promise<string | null> {
  const fromEnv = source.env?.trim();
  if (fromEnv) return fromEnv;
  try {
    const text = (await Bun.file(source.file).text()).trim();
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

/** Constant-time check of an `authorization: Bearer <token>` header. */
export function bearerMatches(header: string | null, token: string): boolean {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  const given = match?.[1];
  if (!given) return false;
  // Hash both sides so lengths match and the comparison leaks nothing about the token's length.
  const a = new Bun.CryptoHasher("sha256").update(given).digest();
  const b = new Bun.CryptoHasher("sha256").update(token).digest();
  return timingSafeEqual(a, b);
}
