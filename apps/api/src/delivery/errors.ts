/** What went wrong with a send. The message is shown and stored: it never holds a secret. */
export class DeliveryError extends Error {
  constructor(
    readonly category: string,
    message: string,
    readonly opts: { temporary?: boolean; retryAfterMs?: number } = {},
  ) {
    super(message);
  }
  get temporary(): boolean {
    return this.opts.temporary ?? false;
  }
}

export const MAX_RETRY_AFTER_MS = 2 * 60 * 60 * 1000;

/** A Retry-After header (seconds or a date) in milliseconds, at most two hours. */
export function retryAfterMs(header: string | undefined, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const text = header.trim();
  const ms = /^\d{1,9}$/.test(text) ? Number(text) * 1000 : Date.parse(text) - now;
  if (!Number.isFinite(ms)) return undefined;
  return Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS);
}
