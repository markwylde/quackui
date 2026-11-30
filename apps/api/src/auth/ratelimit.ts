import type { SQL } from "bun";

export const RATE_WINDOW_MINUTES = 15;
export const EMAIL_LIMIT = 10;
export const IP_LIMIT = 50;

export const emailKey = (email: string) => `email:${email.trim().toLowerCase()}`;
export const ipKey = (ip: string) => `ip:${ip}`;

export type Attempt = { limited: boolean; ids: string[] };

/**
 * Atomically check the email and IP limits and, unless one is reached, record an attempt against
 * both. Recording before the password is checked means concurrent attempts are all counted; a
 * successful login calls `forgiveAttempt` so only failures accumulate. A refused attempt records
 * nothing, so retrying cannot keep a limit going.
 */
export function beginAttempt(sql: SQL, email: string, ip: string): Promise<Attempt> {
  return admit(sql, [emailKey(email), EMAIL_LIMIT], [ipKey(ip), IP_LIMIT]);
}

export const RESET_EMAIL_LIMIT = 3;
export const RESET_IP_LIMIT = 20;

/** The same for password reset requests, counted apart from sign-ins. */
export function beginResetRequest(sql: SQL, email: string, ip: string): Promise<Attempt> {
  return admit(
    sql,
    [`reset-${emailKey(email)}`, RESET_EMAIL_LIMIT],
    [`reset-${ipKey(ip)}`, RESET_IP_LIMIT],
  );
}

type Limit = [key: string, limit: number];

function admit(sql: SQL, [ek, emailLimit]: Limit, [ik, ipLimit]: Limit): Promise<Attempt> {
  return sql.begin(async (tx) => {
    // Serialise attempts per key so concurrent requests cannot all slip under the limit. The count
    // is a later statement, so it sees what the previous lock holder committed.
    for (const k of [ek, ik].sort()) await tx`SELECT pg_advisory_xact_lock(hashtext(${k}))`;
    const [prior]: { email: number; ip: number }[] = await tx`
      SELECT count(*) FILTER (WHERE key = ${ek})::int AS email,
             count(*) FILTER (WHERE key = ${ik})::int AS ip
      FROM login_attempts
      WHERE key IN (${ek}, ${ik})
        AND attempted_at > now() - make_interval(mins => ${RATE_WINDOW_MINUTES})`;
    if (!prior || prior.email >= emailLimit || prior.ip >= ipLimit) {
      return { limited: true, ids: [] };
    }
    const rows: { id: string }[] = await tx`
      INSERT INTO login_attempts (key) VALUES (${ek}), (${ik}) RETURNING id::text AS id`;
    return { limited: false, ids: rows.map((r) => r.id) };
  });
}

/** Forget an email's failed sign-ins; the IP's stay. */
export async function forgiveEmail(sql: SQL, email: string) {
  await sql`DELETE FROM login_attempts WHERE key = ${emailKey(email)}`;
}

export async function forgiveAttempt(sql: SQL, attempt: Attempt) {
  if (attempt.ids.length === 0) return;
  await sql`DELETE FROM login_attempts WHERE id IN ${sql(attempt.ids.map(Number))}`;
}
