import { SQL } from "bun";

export type Sql = SQL;

export function createSql(url: string): SQL {
  return new SQL(url, { max: 10, idleTimeout: 30, connectionTimeout: 10 });
}

/** Wait for Postgres to accept connections instead of crash-looping. */
export async function waitForDatabase(sql: SQL, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let delay = 250;
  for (;;) {
    try {
      await sql`SELECT 1`;
      return;
    } catch (err) {
      if (Date.now() > deadline) throw err;
      await Bun.sleep(delay);
      delay = Math.min(delay * 2, 2000);
    }
  }
}

/** Stable advisory lock keys (int8). */
export const LOCKS = {
  startup: 7_231_001,
  adminGuard: 7_231_002,
  samples: 7_231_003,
  sourcesScan: 7_231_004,
  /** Namespace for per-source locks: pg_advisory_lock(LOCKS.source, hashtext(id)). */
  source: 7_231_005,
  /** Serialises folder tree changes (create, move, delete), so moves can't race into a cycle. */
  folders: 7_231_006,
  /** Serialises row security enable, model grants and model saves for overlap checks. */
  rowSecurity: 7_231_007,
  /** Serialises choosing the account email destination. */
  accountEmail: 7_231_008,
  /** Namespace for per-aggregate build locks: one build of an aggregate at a time. */
  aggregate: 7_231_009,
} as const;

/** Like holdAdvisoryLock, but non-blocking: resolves null when another session holds it. */
export async function tryAdvisoryLock(
  sql: SQL,
  key: number,
): Promise<(() => Promise<void>) | null> {
  const conn = await sql.reserve();
  try {
    const [row] = await conn`SELECT pg_try_advisory_lock(${key}) AS ok`;
    if (!row?.ok) {
      conn.release();
      return null;
    }
  } catch (err) {
    conn.release();
    throw err;
  }
  return async () => {
    try {
      await conn`SELECT pg_advisory_unlock(${key})`;
    } finally {
      conn.release();
    }
  };
}

/** Session-level per-source lock (two-key form), held on a dedicated connection. */
export function holdSourceLock(sql: SQL, sourceId: string): Promise<() => Promise<void>> {
  return holdKeyedLock(sql, LOCKS.source, sourceId);
}

/** Session-level lock on one id in a namespace (two-key form), held on a dedicated connection. */
export async function holdKeyedLock(
  sql: SQL,
  namespace: number,
  id: string,
): Promise<() => Promise<void>> {
  const conn = await sql.reserve();
  try {
    await conn`SELECT pg_advisory_lock(${namespace}, hashtext(${id}))`;
  } catch (err) {
    conn.release();
    throw err;
  }
  return async () => {
    try {
      await conn`SELECT pg_advisory_unlock(${namespace}, hashtext(${id}))`;
    } finally {
      conn.release();
    }
  };
}

/**
 * Hold a session-level advisory lock on a dedicated connection. Postgres releases it if this
 * process dies, so an interrupted holder never blocks the next one.
 */
export async function holdAdvisoryLock(sql: SQL, key: number): Promise<() => Promise<void>> {
  const conn = await sql.reserve();
  try {
    await conn`SELECT pg_advisory_lock(${key})`;
  } catch (err) {
    conn.release();
    throw err;
  }
  return async () => {
    try {
      await conn`SELECT pg_advisory_unlock(${key})`;
    } finally {
      conn.release();
    }
  };
}
