import type { SQL } from "bun";

export const RATE_WINDOW_MINUTES = 15;
export const EMAIL_LIMIT = 10;
export const IP_LIMIT = 50;

export const emailKey = (email: string) => `email:${email.trim().toLowerCase()}`;
export const ipKey = (ip: string) => `ip:${ip}`;

export type Attempt = { limited: boolean; ids: string[] };

/**
 * Atomically check some keys' limits and, unless one is reached, record an attempt against each.
 * Recording before the password is checked means concurrent attempts are all counted; a success
 * calls `forgiveAttempt` so only failures accumulate. A refused attempt records nothing, so
 * retrying cannot keep a limit going.
 */
export async function beginAttempts(
  sql: SQL,
  limits: { key: string; limit: number }[],
): Promise<Attempt> {
  return sql.begin(async (tx) => {
    // Serialise attempts per key so concurrent requests cannot all slip under the limit. The count
    // is a later statement, so it sees what the previous lock holder committed.
    for (const k of limits.map((l) => l.key).sort())
      await tx`SELECT pg_advisory_xact_lock(hashtext(${k}))`;
    for (const { key, limit } of limits) {
      const [prior]: { n: number }[] = await tx`
        SELECT count(*)::int AS n FROM login_attempts
        WHERE key = ${key}
          AND attempted_at > now() - make_interval(mins => ${RATE_WINDOW_MINUTES})`;
      if (!prior || prior.n >= limit) return { limited: true, ids: [] };
    }
    const ids: string[] = [];
    for (const { key } of limits) {
      const [row]: { id: string }[] = await tx`
        INSERT INTO login_attempts (key) VALUES (${key}) RETURNING id::text AS id`;
      if (row) ids.push(row.id);
    }
    return { limited: false, ids };
  });
}

/** An attempt to sign in with a password. */
export const beginAttempt = (sql: SQL, email: string, ip: string): Promise<Attempt> =>
  beginAttempts(sql, [
    { key: emailKey(email), limit: EMAIL_LIMIT },
    { key: ipKey(ip), limit: IP_LIMIT },
  ]);

export const RESET_EMAIL_LIMIT = 3;
export const RESET_IP_LIMIT = 20;

/** The same for password reset requests, counted apart from sign-ins. */
export const beginResetRequest = (sql: SQL, email: string, ip: string): Promise<Attempt> =>
  beginAttempts(sql, [
    { key: `reset-${emailKey(email)}`, limit: RESET_EMAIL_LIMIT },
    { key: `reset-${ipKey(ip)}`, limit: RESET_IP_LIMIT },
  ]);

/** Forget an email's failed sign-ins; the IP's stay. */
export async function forgiveEmail(sql: SQL, email: string) {
  await sql`DELETE FROM login_attempts WHERE key = ${emailKey(email)}`;
}

export async function forgiveAttempt(sql: SQL, attempt: Attempt) {
  if (attempt.ids.length === 0) return;
  await sql`DELETE FROM login_attempts WHERE id IN ${sql(attempt.ids.map(Number))}`;
}
