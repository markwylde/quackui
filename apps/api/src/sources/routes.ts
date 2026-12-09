import { existsSync, mkdirSync, renameSync, rmSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { detectFormat, type FileFormat, formatOfName, SOURCE_EXTENSIONS } from "@quackui/catalog";
import {
  scopeAllows,
  tableKey,
  UPLOAD_NAME_MAX,
  UpdateCsvSettingsRequestSchema,
} from "@quackui/shared";
import { withheldColumns } from "../access/columns.ts";
import { type Actor, isAdmin, requireSource, usableSources } from "../access/index.ts";
import { securedTablesOf } from "../access/rows.ts";
import { LOCKS } from "../db.ts";
import { errors, type Handler, json } from "../http.ts";
import { log } from "../log.ts";
import {
  catalogOf,
  connectionDetail,
  csvDialectOf,
  csvSettingsOf,
  dialectSummary,
  formatOf,
  type PostgresConnectionRow,
  type SourceRow,
  type SourceWithCatalogRow,
  toSource,
  toSourceFor,
  UUID_RE,
} from "./repo.ts";
import { runCatalogWorker } from "./service.ts";

const PROBE_TIMEOUT_MS = 60_000;

const FORMAT_NOUN: Record<FileFormat, string> = {
  duckdb: "a DuckDB database",
  parquet: "a Parquet file",
  csv: "a CSV file",
};

/** The CSV settings and detected dialect of a CSV source, for the detail response. */
const csvOf = (row: SourceWithCatalogRow) =>
  formatOf(row) === "csv"
    ? { settings: csvSettingsOf(row), dialect: dialectSummary(csvDialectOf(row)) }
    : null;

function sourceId(params: Record<string, string>): string {
  const id = params.id ?? "";
  if (!UUID_RE.test(id)) throw errors.notFound("Source not found");
  // Canonical form: advisory-lock keys and upload directory names use the lowercase id.
  return id.toLowerCase();
}

/**
 * `../../etc/x.csv` -> `x.csv.duckdb`; keeps letters, digits, dot, dash, underscore and space, and
 * makes the extension match the format the contents were found to be.
 */
export function sanitizeUploadName(raw: string, format: FileFormat): string {
  const last = raw.split(/[\\/]/).pop() ?? "";
  let name = last
    .replace(/[^A-Za-z0-9._ -]/g, "_")
    .replace(/^[.\s]+/, "")
    .trim();
  if (!name) name = "upload";
  if (formatOfName(name) !== format) {
    const ext = SOURCE_EXTENSIONS[format][0];
    name = `${name.slice(0, UPLOAD_NAME_MAX - ext.length)}${ext}`;
  }
  if (name.length > UPLOAD_NAME_MAX) {
    const ext = name.slice(name.lastIndexOf("."));
    name = name.slice(0, UPLOAD_NAME_MAX - ext.length) + ext;
  }
  return name;
}

export function sourceRoutes(handler: Handler) {
  return {
    "/api/sources": {
      GET: handler({ access: "viewer" }, async (ctx) => {
        const { sql } = ctx.deps;
        const rows: SourceRow[] = await sql`
          SELECT * FROM sources WHERE id IN (${usableSources(sql, ctx.user as Actor)})
          ORDER BY location, relative_path`;
        const admin = isAdmin(ctx.user as Actor);
        return {
          sources: rows.map((r) => toSourceFor(r, admin)),
          scanning: await ctx.deps.sources.isScanning(),
        };
      }),
    },

    "/api/sources/scan": {
      POST: handler({ access: "admin" }, async (ctx) => {
        await ctx.deps.sources.requestScan();
        return json({ scanning: true }, { status: 202 });
      }),
    },

    "/api/sources/upload": {
      POST: handler({ access: "admin" }, async (ctx) => {
        const { sql, config, sources } = ctx.deps;
        const max = config.maxUploadBytes;
        const declared = Number(ctx.req.headers.get("content-length") ?? Number.NaN);
        if (declared > max)
          throw errors.tooLarge(`Uploads are limited to ${Math.round(max / 1048576)} MB`);
        if (!ctx.req.body) throw errors.badRequest("Send the file as the request body");

        const id = crypto.randomUUID();
        const incoming = join(config.uploadsDir, ".incoming");
        const tmp = join(incoming, id);
        mkdirSync(incoming, { recursive: true });
        try {
          const sink = Bun.file(tmp).writer();
          let bytes = 0;
          try {
            for await (const chunk of ctx.req.body) {
              bytes += chunk.byteLength;
              if (bytes > max)
                throw errors.tooLarge(`Uploads are limited to ${Math.round(max / 1048576)} MB`);
              sink.write(chunk);
            }
          } finally {
            await sink.end();
          }
          if (ctx.req.signal.aborted || (Number.isFinite(declared) && bytes !== declared))
            throw errors.badRequest("Upload transfer was interrupted");
          const rawName = new URL(ctx.req.url).searchParams.get("name") ?? "";
          // DuckDB and Parquet by contents; CSV, which has no marker, only by name.
          const format: FileFormat | null =
            detectFormat(tmp) ?? (formatOfName(rawName) === "csv" ? "csv" : null);
          if (!format)
            throw errors.badRequest(
              "That file is not a DuckDB database, Parquet file or CSV file (CSV files must end in .csv or .tsv)",
            );
          const name = sanitizeUploadName(rawName, format);
          try {
            await runCatalogWorker<number>(
              { op: "probe", path: tmp, roots: [incoming], format },
              PROBE_TIMEOUT_MS,
            );
          } catch (err) {
            throw errors.badRequest(
              `That file could not be opened as ${FORMAT_NOUN[format]}: ${(err as Error).message}`,
            );
          }
          if (ctx.req.signal.aborted) throw errors.badRequest("Upload transfer was interrupted");
          const st = statSync(tmp);
          const row = await sql.begin(async (tx) => {
            const [r]: SourceRow[] = await tx`
              INSERT INTO sources (id, location, relative_path, name, size_bytes, mtime_ms, created_by)
              VALUES (${id}, 'uploads', ${`${id}/${name}`}, ${name}, ${st.size}, ${Math.floor(st.mtimeMs)},
                      ${ctx.user?.id ?? null})
              RETURNING *`;
            // Before the file moves, so a failed entry leaves none behind.
            await ctx.audit(tx, {
              action: "source.upload",
              target: { type: "source", id, name },
              details: { bytes: st.size },
            });
            const dir = join(config.uploadsDir, id);
            mkdirSync(dir, { recursive: true });
            renameSync(tmp, join(dir, name));
            return r as SourceRow;
          });
          const source = toSource(row);
          try {
            await sources.requestScan();
            return json({ source }, { status: 201 });
          } catch (err) {
            log.warn("uploaded source scan request failed", { source: id, error: String(err) });
            return json(
              { source, scanWarning: "The file was uploaded, but the scan could not be queued." },
              { status: 201 },
            );
          }
        } finally {
          if (existsSync(tmp)) unlinkSync(tmp);
        }
      }),
    },

    "/api/sources/:id/csv-settings": {
      PUT: handler({ access: "admin", body: UpdateCsvSettingsRequestSchema }, async (ctx, body) => {
        const id = sourceId(ctx.params);
        const { sql, sources } = ctx.deps;
        // Not under the per-source advisory lock, which an introspection holds for minutes: the
        // version bump makes that introspection discard its result instead (design D7).
        const row = await sql.begin(async (tx) => {
          const [r]: SourceRow[] = await tx`SELECT * FROM sources WHERE id = ${id} FOR UPDATE`;
          if (!r) throw errors.notFound("Source not found");
          if (formatOf(r) !== "csv")
            throw errors.conflict("Read settings apply to CSV sources only");
          const [u]: SourceRow[] = await tx`
              UPDATE sources SET csv_settings = ${body.settings}::jsonb,
                csv_settings_version = csv_settings_version + 1,
                status = CASE WHEN status = 'missing' THEN status ELSE 'pending' END,
                needs_refresh = false, updated_at = now()
              WHERE id = ${id} RETURNING *`;
          await ctx.audit(tx, {
            action: "source.csv_settings",
            target: { type: "source", id, name: r.name },
            details: { settings: body.settings },
          });
          return u as SourceRow;
        });
        try {
          await sources.requestScan();
        } catch (err) {
          log.warn("source scan request after CSV settings failed", {
            source: id,
            error: String(err),
          });
        }
        return { source: toSource(row) };
      }),
    },

    "/api/sources/:id": {
      GET: handler({ access: "viewer" }, async (ctx) => {
        const id = sourceId(ctx.params);
        await requireSource(ctx.deps.sql, ctx.user as Actor, id);
        const [row]: SourceWithCatalogRow[] = await ctx.deps.sql`
          SELECT s.*, c.catalog, c.stats, c.csv_dialect FROM sources s
          LEFT JOIN source_catalogs c ON c.source_id = s.id WHERE s.id = ${id}`;
        if (!row) throw errors.notFound("Source not found");
        const { catalog, stats } = catalogOf(row);
        const user = ctx.user as Actor;
        const csv = csvOf(row);
        // Connection details: admins only, and a token also needs admin:read.
        let postgres = null;
        if (
          row.location === "postgres" &&
          isAdmin(user) &&
          scopeAllows(ctx.tokenScopes, "admin:read")
        ) {
          const [c]: PostgresConnectionRow[] = await ctx.deps.sql`
            SELECT * FROM postgres_connections WHERE source_id = ${id}`;
          postgres = c ? connectionDetail(c) : null;
        }
        if (isAdmin(user) || !catalog)
          return { source: toSourceFor(row, isAdmin(user)), catalog, stats, csv, postgres };
        // Statistics of tables a row-secured model reads are withheld from non-admins (D10).
        const secured = await securedTablesOf(ctx.deps.sql, id);
        const shown = await withheldColumns(ctx.deps.sql, user, id, catalog, stats);
        if (!secured.size || !shown.catalog)
          return { source: toSourceFor(row, isAdmin(user)), ...shown, csv };
        const keyOf = (t: { schema: string; name: string }) => tableKey(t.schema, t.name);
        return {
          source: toSourceFor(row, isAdmin(user)),
          catalog: {
            tables: shown.catalog.tables.map((t) => {
              if (!secured.has(keyOf(t))) return t;
              const { rowCount: _, ...rest } = t;
              return rest;
            }),
          },
          stats: shown.stats && {
            ...shown.stats,
            columns: Object.fromEntries(
              Object.entries(shown.stats.columns).filter(([k]) => !secured.has(k)),
            ),
            dependencies: shown.stats.dependencies.filter((d) => !secured.has(d.table)),
          },
          withheldStats: [...secured].sort(),
          csv,
        };
      }),
      DELETE: handler({ access: "admin" }, async (ctx) => {
        const id = sourceId(ctx.params);
        const { sql, config } = ctx.deps;
        const location = await sql.begin(async (tx) => {
          await tx`SELECT pg_advisory_xact_lock(${LOCKS.source}, hashtext(${id}))`;
          const [row]: SourceRow[] = await tx`SELECT * FROM sources WHERE id = ${id} FOR UPDATE`;
          if (!row) throw errors.notFound("Source not found");
          // Postgres sources hold credentials: a token needs admin:write to remove one.
          if (
            !scopeAllows(
              ctx.tokenScopes,
              row.location === "postgres" ? "admin:write" : "models:write",
            )
          )
            throw errors.forbidden("This token's scopes don't allow that");
          if (row.location === "data")
            throw errors.conflict(
              "Sources in the data folder can't be deleted here; remove the file from the data folder instead",
            );
          const users: { name: string }[] = await tx`
            SELECT DISTINCT m.name::text AS name FROM model_version_sources v
            JOIN models m ON m.id = v.model_id WHERE v.source_id = ${id} ORDER BY 1`;
          if (users.length)
            throw errors.conflict(
              `This source is used by model ${users.map((u) => `"${u.name}"`).join(", ")}`,
            );
          await tx`DELETE FROM sources WHERE id = ${id}`;
          await ctx.audit(tx, {
            action: "source.delete",
            target: { type: "source", id, name: row.name },
            ...(row.location === "postgres" ? { details: { kind: "postgres" } } : {}),
          });
          return row.location;
        });
        // The upload directory is named after the source id (checked to be a uuid above).
        if (location === "uploads")
          rmSync(join(config.uploadsDir, id), { recursive: true, force: true });
      }),
    },
  };
}
