import type { SQL } from "bun";

export const RATE_WINDOW_MINUTES = 15;
export const EMAIL_LIMIT = 10;
export const IP_LIMIT = 50;

export const emailKey = (email: string) => `email:${email.trim().toLowerCase()}`;
export const ipKey = (ip: string) => `ip:${ip}`;

export type Attempt = { limited: boolean; ids: string[] };

/**
 * Atomically record an attempt against the email and IP keys and report whether either key had
 * already reached its limit in the window. Recording first means concurrent attempts are all
 * counted; a successful login calls `forgiveAttempt` so only failures accumulate.
 */
export async function beginAttempt(sql: SQL, email: string, ip: string): Promise<Attempt> {
  const ek = emailKey(email);
  const ik = ipKey(ip);
  const rows: { id: string; key: string; prior: number }[] = await sql.begin(async (tx) => {
    // Serialise attempts per key so concurrent requests cannot all slip under the limit.
    for (const k of [ek, ik].sort()) await tx`SELECT pg_advisory_xact_lock(hashtext(${k}))`;
    return tx`
    WITH ins AS (
      INSERT INTO login_attempts (key) VALUES (${ek}), (${ik}) RETURNING id, key
    )
    SELECT ins.id::text AS id, ins.key, (
      SELECT count(*)::int FROM login_attempts a
      WHERE a.key = ins.key AND a.attempted_at > now() - make_interval(mins => ${RATE_WINDOW_MINUTES})
    ) AS prior
    FROM ins`;
  });
  // The CTE's inserted rows are not visible to the subquery (same snapshot), so `prior` counts
  // earlier attempts only.
  const limited = rows.some((r) => (r.key === ek ? r.prior >= EMAIL_LIMIT : r.prior >= IP_LIMIT));
  return { limited, ids: rows.map((r) => r.id) };
}

export async function forgiveAttempt(sql: SQL, attempt: Attempt) {
  if (attempt.ids.length === 0) return;
  await sql`DELETE FROM login_attempts WHERE id IN ${sql(attempt.ids.map(Number))}`;
}
