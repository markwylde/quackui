import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { type DuckDBConnection, DuckDBInstance, version as duckdbVersion } from "@duckdb/node-api";
import { type PostgresConnection, PostgresConnectionSchema } from "@quackui/shared";

/** Connection attempts give up after this long (seconds), so a test or scan never hangs on it. */
export const CONNECT_TIMEOUT_S = 10;

/** Where QuackUI keeps DuckDB extensions: the image sets it; tests and dev use the repo's folder. */
export function extensionDir(env: Record<string, string | undefined> = process.env): string {
  return (
    env.QUACKUI_DUCKDB_EXTENSION_DIR ||
    resolve(import.meta.dir, "..", "..", "..", ".duckdb-extensions")
  );
}

/**
 * True when the Postgres extension for this DuckDB version has been installed into `dir` (DuckDB
 * keeps one folder per version, so one left from an older version doesn't count).
 */
export function hasPostgresExtension(dir = extensionDir()): boolean {
  try {
    return findFile(join(dir, duckdbVersion()), "postgres_scanner.duckdb_extension");
  } catch {
    return false;
  }
}

function findFile(dir: string, name: string): boolean {
  if (!existsSync(dir)) return false;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isFile() && e.name === name) return true;
    if (e.isDirectory() && findFile(join(dir, e.name), name)) return true;
  }
  return false;
}

/** Install the Postgres extension into `dir` (build time and test setup; needs the network). */
export async function installPostgresExtension(dir = extensionDir()): Promise<void> {
  if (hasPostgresExtension(dir)) return;
  mkdirSync(dir, { recursive: true });
  const { DuckDBInstance } = await import("@duckdb/node-api");
  const db = await DuckDBInstance.create(":memory:", { extension_directory: dir });
  const con = await db.connect();
  try {
    await con.run("INSTALL postgres");
  } finally {
    con.closeSync();
    db.closeSync();
  }
}

export class PostgresSupportMissing extends Error {
  constructor() {
    super("Postgres support isn't installed in this QuackUI image");
  }
}

/** Load the Postgres extension from QuackUI's own folder; never downloads anything. */
export async function loadPostgres(con: DuckDBConnection, dir = extensionDir()) {
  if (!hasPostgresExtension(dir)) throw new PostgresSupportMissing();
  const lit = (s: string) => `'${s.replaceAll("'", "''")}'`;
  await con.run(`SET extension_directory = ${lit(dir)}`);
  try {
    await con.run("LOAD postgres");
  } catch {
    throw new PostgresSupportMissing();
  }
}

/** A value quoted for a libpq connection string. */
const pq = (v: string) => `'${v.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

const SSL_MODE: Record<PostgresConnection["sslMode"], string> = {
  disable: "disable",
  prefer: "prefer",
  require: "require",
  "verify-full": "verify-full",
};

/**
 * The libpq connection string for validated details. Never accepts a raw string: every value is
 * validated again and quoted, and the session is read-only, in UTC and bounded by `timeoutMs`.
 */
export function postgresDsn(
  connection: PostgresConnection,
  password: string,
  timeoutMs: number,
  session?: string,
): string {
  const c = PostgresConnectionSchema.parse(connection);
  if (!password) throw new Error("A password is required");
  if (session !== undefined && !SESSION.test(session)) throw new Error("Invalid session tag");
  const ms = Math.max(1, Math.floor(timeoutMs));
  const options = `-c default_transaction_read_only=on -c statement_timeout=${ms} -c TimeZone=UTC`;
  return [
    `host=${pq(c.host)}`,
    `port=${c.port}`,
    `dbname=${pq(c.database)}`,
    `user=${pq(c.username)}`,
    `password=${pq(password)}`,
    `sslmode=${SSL_MODE[c.sslMode]}`,
    `connect_timeout=${CONNECT_TIMEOUT_S}`,
    `application_name=${session ? `quackui-${session}` : "quackui"}`,
    "passfile=/dev/null",
    `options=${pq(options)}`,
  ].join(" ");
}

const SESSION = /^[a-z0-9]{1,40}$/;

/**
 * Cancel whatever the sessions tagged `session` are running on the server. DuckDB's interrupt
 * doesn't reach libpq, so an aborted query would otherwise run on until its statement timeout.
 * Best effort: a role may cancel its own sessions, and that is all this asks for.
 */
export async function cancelPostgresSessions(
  connection: PostgresConnection,
  password: string,
  session: string,
  dir = extensionDir(),
): Promise<number> {
  if (!SESSION.test(session)) throw new Error("Invalid session tag");
  const db = await DuckDBInstance.create(":memory:", {
    autoload_known_extensions: "false",
    autoinstall_known_extensions: "false",
    threads: "1",
  });
  const con = await db.connect();
  try {
    await loadPostgres(con, dir);
    const dsn = postgresDsn(connection, password, 5_000);
    await con.run(`ATTACH '${dsn.replaceAll("'", "''")}' AS pg (TYPE postgres, READ_ONLY)`);
    const reader = await con.runAndReadAll(
      `SELECT * FROM postgres_query('pg', 'SELECT count(*) FILTER (WHERE pg_cancel_backend(pid))::int AS n
         FROM pg_stat_activity WHERE application_name = ''quackui-${session}''')`,
    );
    return Number(reader.getRows()[0]?.[0] ?? 0);
  } catch (e) {
    throw postgresError(e);
  } finally {
    con.closeSync();
    db.closeSync();
  }
}

export const POSTGRES_ERROR_CATEGORIES = [
  "host_not_found",
  "connection_refused",
  "timeout",
  "auth_failed",
  "database_not_found",
  "tls_failed",
  "permission_denied",
  "statement_timeout",
  "support_missing",
  "unavailable",
] as const;
export type PostgresErrorCategory = (typeof POSTGRES_ERROR_CATEGORIES)[number];

const SENTENCES: Record<PostgresErrorCategory, string> = {
  host_not_found: "The database host could not be found",
  connection_refused: "The database server refused the connection",
  timeout: "The database server did not answer in time",
  auth_failed: "The database rejected the username or password",
  database_not_found: "The database does not exist on that server",
  tls_failed: "A secure (TLS) connection to the database could not be made",
  permission_denied: "The database role is not allowed to read this data",
  statement_timeout: "The database stopped the statement because it took too long",
  support_missing: "Postgres support isn't installed in this QuackUI image",
  unavailable: "The database could not be read",
};

export const postgresErrorSentence = (c: PostgresErrorCategory) => SENTENCES[c];

/** A Postgres failure reduced to a category and its fixed sentence: never the raw text. */
export class PostgresError extends Error {
  constructor(readonly category: PostgresErrorCategory) {
    super(SENTENCES[category]);
  }
}

/** Map a libpq / server / DuckDB error to a category. The raw message is never kept. */
export function postgresCategory(e: unknown): PostgresErrorCategory {
  if (e instanceof PostgresError) return e.category;
  if (e instanceof PostgresSupportMissing) return "support_missing";
  // Classify the server's words, not the connection string some errors quote (`sslmode=`
  // would otherwise read as a TLS failure).
  const m = ((e as Error)?.message ?? String(e)).replace(/\b\w+=('(?:\\.|[^'\\])*'|\S+)/g, "");
  if (/could not translate host name|Name or service not known|nodename nor servname/i.test(m))
    return "host_not_found";
  if (/canceling statement due to statement timeout/i.test(m)) return "statement_timeout";
  if (/timeout expired|timed out/i.test(m)) return "timeout";
  if (/Connection refused|No route to host|Network is unreachable/i.test(m))
    return "connection_refused";
  if (
    /password authentication failed|no password supplied|authentication failed|no pg_hba|role ".*" does not exist/i.test(
      m,
    )
  )
    return "auth_failed";
  if (/database ".*" does not exist/i.test(m)) return "database_not_found";
  if (/permission denied/i.test(m)) return "permission_denied";
  if (/\bSSL\b|\bTLS\b|certificate/i.test(m)) return "tls_failed";
  return "unavailable";
}

export const postgresError = (e: unknown) => new PostgresError(postgresCategory(e));

/** Every spelling of the password that could appear in text: raw and libpq-escaped. */
function spellings(password: string): string[] {
  const escaped = password.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
  return [...new Set([password, escaped, pq(password)])].filter((s) => s.length >= 1);
}

/** Replace text that contains a password or connection string with a fixed sentence. */
export function scrub(text: string, passwords: string[]): string {
  if (/password=|host=.*dbname=/i.test(text)) return SENTENCES.unavailable;
  for (const p of passwords)
    for (const s of spellings(p)) if (text.includes(s)) return SENTENCES.unavailable;
  return text;
}
