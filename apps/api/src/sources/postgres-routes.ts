/**
 * Postgres sources: add, edit and test connections (postgres-sources design D3, D4, D11). The
 * password is sealed at rest and never returned; errors carry categories, never raw server text.
 */
import { lookup } from "node:dns/promises";
import type { PostgresTarget } from "@quackui/catalog";
import {
  CreatePostgresSourceRequestSchema,
  type PostgresConnection,
  sslModeRank,
  TestPostgresConnectionRequestSchema,
  type TestPostgresConnectionResponse,
  UpdatePostgresSourceRequestSchema,
} from "@quackui/shared";
import type { SQL } from "bun";
import { recordAuditQuietly } from "../audit/record.ts";
import { secretKeyMissing } from "../delivery/secrets.ts";
import { errors, type Handler, HttpError, json } from "../http.ts";
import { log } from "../log.ts";
import { pgCode } from "../reports/routes.ts";
import {
  connectionOf,
  POSTGRES_PASSWORD_FIELD,
  type PostgresConnectionRow,
  type SourceRow,
  toSource,
  UUID_RE,
} from "./repo.ts";
import { CatalogWorkerError, runCatalogWorker, type SourcesService } from "./service.ts";

/** Covers the 10-second connect timeout plus listing the relations. */
const PROBE_TIMEOUT_MS = 45_000;
/** Longer than the probe, so a slow host gets its category instead of a dropped connection. */
const IDLE_TIMEOUT_S = 60;

const nameTaken = () =>
  new HttpError(409, "source_name_taken", "A Postgres source has that name already");

const passwordNeeded = () =>
  errors.badRequest(
    "Enter the password again: it is needed when the host, port, database or username changes, or TLS is weakened",
  );

/** Changing where or as whom the stored password is sent, or weakening TLS, needs it again. */
function needsPassword(before: PostgresConnection, after: PostgresConnection): boolean {
  return (
    before.host.toLowerCase() !== after.host.toLowerCase() ||
    before.port !== after.port ||
    before.database !== after.database ||
    before.username !== after.username ||
    sslModeRank(after.sslMode) < sslModeRank(before.sslMode)
  );
}

/** Every address a host name stands for (itself when it is an address or doesn't resolve). */
async function addressesOf(host: string): Promise<Set<string>> {
  const out = new Set([host]);
  try {
    for (const a of await lookup(host, { all: true })) out.add(a.address);
  } catch {
    // Unresolvable: only the literal name can match.
  }
  return out;
}

/**
 * QuackUI's own database: the same port and database as DATABASE_URL on a host that is, or
 * resolves to, the same address (so an IP, alias or `localhost` spelling doesn't get round it).
 */
export async function isOwnDatabase(databaseUrl: string, c: PostgresConnection): Promise<boolean> {
  let own: URL;
  try {
    own = new URL(databaseUrl);
  } catch {
    return false;
  }
  const norm = (h: string) =>
    h
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "")
      .toLowerCase();
  const port = Number(own.port || 5432);
  const database =
    decodeURIComponent(own.pathname.replace(/^\//, "")) || decodeURIComponent(own.username);
  if (port !== c.port || database !== c.database) return false;
  const [ours, theirs] = await Promise.all([
    addressesOf(norm(own.hostname)),
    addressesOf(norm(c.host)),
  ]);
  return [...theirs].some((a) => ours.has(a));
}

async function refuseOwnDatabase(databaseUrl: string, c: PostgresConnection) {
  if (await isOwnDatabase(databaseUrl, c))
    throw errors.badRequest("QuackUI's own database can't be used as a source");
}

type Probe = { ok: true; tables: number } | { ok: false; category: string; message: string };

async function probe(target: PostgresTarget): Promise<Probe> {
  try {
    const tables = await runCatalogWorker<number>(
      { op: "probe", kind: "postgres", target },
      PROBE_TIMEOUT_MS,
    );
    return { ok: true, tables };
  } catch (err) {
    if (err instanceof CatalogWorkerError && err.category)
      return { ok: false, category: err.category, message: err.message };
    return {
      ok: false,
      category: "timeout",
      message: "The database server did not answer in time",
    };
  }
}

/** Refuse details that don't connect, with the category; nothing is stored. */
async function requireConnects(target: PostgresTarget): Promise<void> {
  const r = await probe(target);
  if (!r.ok)
    throw new HttpError(400, "postgres_connection_failed", r.message, { category: r.category });
}

async function connectionRow(sql: SQL, id: string) {
  const [row]: (SourceRow & PostgresConnectionRow)[] = await sql`
    SELECT s.*, p.* FROM sources s JOIN postgres_connections p ON p.source_id = s.id
    WHERE s.id = ${id} AND s.location::text = 'postgres'`;
  return row ?? null;
}

function sourceId(params: Record<string, string>): string {
  const id = params.id ?? "";
  if (!UUID_RE.test(id)) throw errors.notFound("Source not found");
  return id.toLowerCase();
}

async function requestScan(sources: SourcesService, id: string): Promise<string | undefined> {
  try {
    await sources.requestScan();
    return undefined;
  } catch (err) {
    log.warn("source scan request after a Postgres save failed", {
      source: id,
      error: String(err),
    });
    return "The source was saved, but the scan could not be queued.";
  }
}

export function postgresSourceRoutes(handler: Handler) {
  const timeout = (sources: SourcesService) =>
    Math.min(PROBE_TIMEOUT_MS, sources.introspectTimeoutMs);

  return {
    "/api/sources/postgres": {
      POST: handler(
        { access: "admin", body: CreatePostgresSourceRequestSchema, idleTimeout: IDLE_TIMEOUT_S },
        async (ctx, body) => {
          const { sql, sources, config } = ctx.deps;
          if (!sources.box.available) throw secretKeyMissing("Postgres sources");
          await refuseOwnDatabase(config.databaseUrl, body.connection);
          await requireConnects({
            connection: body.connection,
            password: body.password,
            timeoutMs: timeout(sources),
          });
          const id = crypto.randomUUID();
          const sealed = await sources.box.seal(id, POSTGRES_PASSWORD_FIELD, body.password);
          const c = body.connection;
          let row: SourceRow;
          try {
            row = await sql.begin(async (tx) => {
              const [r]: SourceRow[] = await tx`
                INSERT INTO sources (id, location, relative_path, name, created_by)
                VALUES (${id}, 'postgres', ${body.name}, ${body.name}, ${ctx.user?.id ?? null})
                RETURNING *`;
              await tx`
                INSERT INTO postgres_connections
                  (source_id, host, port, database, username, ssl_mode, schemas, password_sealed)
                VALUES (${id}, ${c.host}, ${c.port}, ${c.database}, ${c.username}, ${c.sslMode},
                        ${c.schemas}::text[], ${sealed})`;
              await ctx.audit(tx, {
                action: "source.postgres.create",
                target: { type: "source", id, name: body.name },
                details: { host: c.host, port: c.port, database: c.database, username: c.username },
              });
              return r as SourceRow;
            });
          } catch (err) {
            if (pgCode(err) === "23505") throw nameTaken();
            throw err;
          }
          const scanWarning = await requestScan(sources, id);
          return json(
            { source: toSource(row), ...(scanWarning ? { scanWarning } : {}) },
            { status: 201 },
          );
        },
      ),
    },

    "/api/sources/postgres/test": {
      POST: handler(
        { access: "admin", body: TestPostgresConnectionRequestSchema, idleTimeout: IDLE_TIMEOUT_S },
        async (ctx, body): Promise<TestPostgresConnectionResponse> => {
          const { sql, sources, config } = ctx.deps;
          if (!sources.box.available) throw secretKeyMissing("Postgres sources");
          let password = body.password;
          let saved: Awaited<ReturnType<typeof connectionRow>> = null;
          if (body.sourceId) {
            saved = await connectionRow(sql, body.sourceId.toLowerCase());
            if (!saved) throw errors.notFound("Source not found");
            if (!password) {
              if (needsPassword(connectionOf(saved), body.connection)) throw passwordNeeded();
              password = await sources.box.open(
                saved.source_id,
                POSTGRES_PASSWORD_FIELD,
                saved.password_sealed,
              );
            }
          }
          if (!password) throw errors.badRequest("Enter the password");
          await refuseOwnDatabase(config.databaseUrl, body.connection);
          const out = await probe({
            connection: body.connection,
            password,
            timeoutMs: timeout(sources),
          });
          await recordAuditQuietly(() =>
            ctx.audit(sql, {
              action: "source.postgres.test",
              outcome: out.ok ? "success" : "failure",
              target: saved
                ? { type: "source", id: saved.source_id, name: saved.name }
                : { type: "source", name: body.connection.host },
              details: {
                host: body.connection.host,
                database: body.connection.database,
                ...(out.ok ? { tables: out.tables } : { reason: out.category }),
              },
            }),
          );
          return out;
        },
      ),
    },

    "/api/sources/:id/postgres": {
      PUT: handler(
        { access: "admin", body: UpdatePostgresSourceRequestSchema, idleTimeout: IDLE_TIMEOUT_S },
        async (ctx, body) => {
          const id = sourceId(ctx.params);
          const { sql, sources, config } = ctx.deps;
          const saved = await connectionRow(sql, id);
          if (!saved) throw errors.notFound("Source not found");
          if (!sources.box.available) throw secretKeyMissing("Postgres sources");
          const before = connectionOf(saved);
          if (!body.password && needsPassword(before, body.connection)) throw passwordNeeded();
          const password =
            body.password ??
            (await sources.box.open(id, POSTGRES_PASSWORD_FIELD, saved.password_sealed));
          await refuseOwnDatabase(config.databaseUrl, body.connection);
          await requireConnects({
            connection: body.connection,
            password,
            timeoutMs: timeout(sources),
          });
          const sealed = body.password
            ? await sources.box.seal(id, POSTGRES_PASSWORD_FIELD, body.password)
            : saved.password_sealed;
          const c = body.connection;
          const changed = [
            ...(saved.name !== body.name ? ["name"] : []),
            ...(["host", "port", "database", "username", "sslMode"] as const).filter(
              (k) => before[k] !== c[k],
            ),
            ...(JSON.stringify(before.schemas) !== JSON.stringify(c.schemas) ? ["schemas"] : []),
            ...(body.password ? ["password"] : []),
          ];
          let row: SourceRow;
          try {
            row = await sql.begin(async (tx) => {
              const [current]: SourceRow[] = await tx`
                SELECT * FROM sources WHERE id = ${id} FOR UPDATE`;
              if (!current) throw errors.notFound("Source not found");
              const updated = await tx`
                UPDATE postgres_connections SET host = ${c.host}, port = ${c.port},
                  database = ${c.database}, username = ${c.username}, ssl_mode = ${c.sslMode},
                  schemas = ${c.schemas}::text[], password_sealed = ${sealed},
                  version = version + 1, updated_at = now()
                WHERE source_id = ${id} AND version = ${saved.version}`;
              // Another admin saved meanwhile: our stored-password and change list are stale.
              if (!updated.count)
                throw errors.conflict(
                  "Someone else changed this source meanwhile; reopen it and save again",
                );
              // Read again with the new details; work started with the old ones is discarded.
              const [u]: SourceRow[] = await tx`
                UPDATE sources SET name = ${body.name}, relative_path = ${body.name},
                  status = 'pending', needs_refresh = false, error = NULL, updated_at = now()
                WHERE id = ${id} RETURNING *`;
              await ctx.audit(tx, {
                action: "source.postgres.update",
                target: { type: "source", id, name: body.name },
                details: { changed },
              });
              return u as SourceRow;
            });
          } catch (err) {
            if (pgCode(err) === "23505") throw nameTaken();
            throw err;
          }
          const scanWarning = await requestScan(sources, id);
          return { source: toSource(row), ...(scanWarning ? { scanWarning } : {}) };
        },
      ),
    },
  };
}
