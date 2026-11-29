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
export async function beginAttempt(sql: SQL, email: string, ip: string): Promise<Attempt> {
  const ek = emailKey(email);
  const ik = ipKey(ip);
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
    if (!prior || prior.email >= EMAIL_LIMIT || prior.ip >= IP_LIMIT) {
      return { limited: true, ids: [] };
    }
    const rows: { id: string }[] = await tx`
      INSERT INTO login_attempts (key) VALUES (${ek}), (${ik}) RETURNING id::text AS id`;
    return { limited: false, ids: rows.map((r) => r.id) };
  });
}

export async function forgiveAttempt(sql: SQL, attempt: Attempt) {
  if (attempt.ids.length === 0) return;
  await sql`DELETE FROM login_attempts WHERE id IN ${sql(attempt.ids.map(Number))}`;
}
