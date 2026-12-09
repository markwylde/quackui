import {
  initialDraft,
  type PublishedDefinition,
  reconcileInference,
  type SourceCatalogs,
  sourceOwners,
  validate,
} from "@quackui/catalog";
import { visibleModel } from "@quackui/query";
import {
  type BindingStamp,
  type CreateModelRequest,
  CreateModelRequestSchema,
  DraftRequestSchema,
  defaultAlias,
  type InferenceReview,
  type ModelDefinition,
  type ModelSourceBinding,
  type ModelSummary,
  modelItems,
  type Problem,
  RefreshModelRequestSchema,
  type SourceChange,
  scopeAllows,
  UpdateModelRequestSchema,
  uniqueAlias,
  type VersionSource,
} from "@quackui/shared";
import type { SQL } from "bun";
import { guardColumns } from "../access/columns.ts";
import { type Actor, isAdmin, requireModel, usableModels, usableSources } from "../access/index.ts";
import { rowAccess } from "../access/rows.ts";
import {
  guardOverlaps,
  guardRules,
  lockRowSecurity,
  overlapDetails,
  pruneOpenTables,
} from "../access/rowsecurity.ts";
import { changesOf as fieldChanges, listChanges } from "../audit/record.ts";
import { type Ctx, errors, type Handler, HttpError, json } from "../http.ts";
import { catalogOf, parseJson, type SourceWithCatalogRow, UUID_RE } from "../sources/repo.ts";
import { checkWriteFeatures } from "../write-features.ts";

type Tx = SQL;

function modelId(params: Record<string, string>): string {
  const id = params.id ?? "";
  if (!UUID_RE.test(id)) throw errors.notFound("Model not found");
  return id.toLowerCase();
}

const problemsError = (message: string, problems: Problem[]) =>
  new HttpError(400, "invalid_model", message, { problems });

function isUniqueViolation(err: unknown): boolean {
  const e = err as { errno?: string; code?: string };
  return e?.errno === "23505" || e?.code === "23505";
}

/** Load sources (with catalogs) and require every one to be ready. */
async function readySources(
  q: Tx,
  bindings: ModelSourceBinding[],
  lock: boolean,
  reviewed?: BindingStamp[],
): Promise<{ catalogs: SourceCatalogs; stamps: BindingStamp[] }> {
  const aliases = new Set<string>();
  const ids = new Set<string>();
  const problems: Problem[] = [];
  for (const b of bindings) {
    if (aliases.has(b.alias))
      problems.push({ code: "duplicate_alias", message: `Alias "${b.alias}" is used twice` });
    if (ids.has(b.sourceId))
      problems.push({ code: "duplicate_source", message: "A source is attached twice" });
    aliases.add(b.alias);
    ids.add(b.sourceId);
  }
  if (problems.length) throw problemsError("The sources are not valid", problems);
  const list = [...ids];
  // Lock the source rows first, then read catalogs in a later statement. Introspection updates a
  // source's catalog and row in one transaction, so once we hold the row lock the catalog we read
  // next is the one matching the fingerprint we record (READ COMMITTED takes a fresh snapshot per
  // statement; a single locking SELECT could pair a new row with an older catalog).
  if (lock) await q`SELECT id FROM sources WHERE id IN ${q(list)} ORDER BY id FOR SHARE`;
  const found: SourceWithCatalogRow[] = await q`
    SELECT s.*, c.catalog, c.stats FROM sources s LEFT JOIN source_catalogs c ON c.source_id = s.id
    WHERE s.id IN ${q(list)}`;
  const rows = new Map(found.map((r) => [r.id, r]));
  const catalogs: SourceCatalogs = Object.create(null);
  const stamps: BindingStamp[] = [];
  const changes: SourceChange[] = [];
  for (const b of bindings) {
    const r = rows.get(b.sourceId);
    if (!r) {
      changes.push({ ...b, reason: "missing" });
      problems.push({ code: "missing_source", message: `Source for "${b.alias}" does not exist` });
      continue;
    }
    const { catalog, stats } = catalogOf(r);
    if (r.status !== "ready" || !catalog || !r.fingerprint) {
      changes.push({
        ...b,
        reason: r.status === "missing" || r.status === "error" ? r.status : "not_ready",
      });
      problems.push({
        code: "source_not_ready",
        message: `Source ${r.name} is ${r.status}; it must be ready`,
      });
      continue;
    }
    if (
      reviewed &&
      reviewed.find((stamp) => stamp.alias === b.alias && stamp.sourceId === b.sourceId)
        ?.fingerprint !== r.fingerprint
    ) {
      changes.push({ ...b, reason: "schema_changed" });
    }
    catalogs[b.alias] = { catalog, stats };
    stamps.push({ ...b, fingerprint: r.fingerprint });
  }
  if (reviewed && changes.length) {
    throw new HttpError(409, "source_conflict", "Some source catalogs changed since review", {
      changes,
      problems,
    });
  }
  if (problems.length) throw problemsError("Some sources are not ready", problems);
  return { catalogs, stamps };
}

type StoredDefinition = PublishedDefinition & { review?: InferenceReview };

async function historyOf(q: Tx, id: string): Promise<StoredDefinition[]> {
  const rows: { definition: unknown; sources: unknown; inference_review: unknown }[] = await q`
    SELECT mv.definition, mv.inference_review,
           jsonb_agg(jsonb_build_object('alias', s.alias, 'sourceId', s.source_id)) AS sources
    FROM model_versions mv JOIN model_version_sources s USING (model_id, version)
    WHERE mv.model_id = ${id} GROUP BY mv.model_id, mv.version ORDER BY mv.version DESC`;
  return rows.map((row) => ({
    definition: parseJson<ModelDefinition>(row.definition) as ModelDefinition,
    sources: parseJson<ModelSourceBinding[]>(row.sources) as ModelSourceBinding[],
    review: parseJson<InferenceReview>(row.inference_review) ?? undefined,
  }));
}

function sourceIdProblems(
  definition: ModelDefinition,
  sources: ModelSourceBinding[],
  history: PublishedDefinition[],
): Problem[] {
  const current = new Map(
    modelItems(definition).map((entry) => [
      entry.item.id,
      sourceOwners(entry, definition, sources),
    ]),
  );
  const collisions = new Set<string>();
  for (const saved of history) {
    for (const entry of modelItems(saved.definition)) {
      if (entry.kind !== "dimensions" && entry.kind !== "measures") continue;
      const owner = current.get(entry.item.id);
      if (owner !== undefined && owner !== sourceOwners(entry, saved.definition, saved.sources)) {
        collisions.add(entry.item.id);
      }
    }
  }
  return [...collisions].map((itemId) => ({
    code: "published_id_source_changed",
    message: `The ID "${itemId}" was published for a different source`,
    itemId,
  }));
}

function versionConflict(currentVersion: number) {
  return new HttpError(
    409,
    "model_version_conflict",
    `This model was changed by someone else (now at version ${currentVersion}); reload it and try again`,
    { currentVersion },
  );
}

async function insertVersion(
  tx: Tx,
  modelId: string,
  version: number,
  body: CreateModelRequest,
  userId: string | null,
  history: StoredDefinition[] = [],
) {
  const { definition, sources, stamps, review } = body;
  if (
    (review && !stamps) ||
    (stamps &&
      (stamps.length !== sources.length ||
        sources.some(
          (source) =>
            !stamps.some(
              (stamp) => stamp.alias === source.alias && stamp.sourceId === source.sourceId,
            ),
        )))
  ) {
    throw problemsError("Review the schema for every attached source before saving", [
      {
        code: "incomplete_source_review",
        message: "Reviewed fingerprints must match the attached sources",
      },
    ]);
  }
  const { catalogs, stamps: currentStamps } = await readySources(tx, sources, true, stamps);
  await guardColumns(
    tx,
    sources.map((s) => ({
      sourceId: s.sourceId.toLowerCase(),
      catalog: (catalogs[s.alias] as NonNullable<SourceCatalogs[string]>).catalog,
    })),
  );
  const problems = [
    ...validate(definition, catalogs),
    ...sourceIdProblems(definition, sources, history),
  ];
  if (problems.length) throw problemsError("The model has problems", problems);
  const savedReview = review ?? history[0]?.review;
  await tx`INSERT INTO model_versions (model_id, version, definition, created_by, inference_review)
           VALUES (${modelId}, ${version}, ${JSON.stringify(definition)}::jsonb, ${userId}, ${savedReview ? JSON.stringify(savedReview) : null}::jsonb)`;
  for (const b of currentStamps) {
    await tx`INSERT INTO model_version_sources (model_id, version, alias, source_id, fingerprint)
             VALUES (${modelId}, ${version}, ${b.alias}, ${b.sourceId}, ${b.fingerprint})`;
  }
}

type ModelRow = {
  id: string;
  name: string;
  description: string | null;
  current_version: number;
  created_at: Date;
  updated_at: Date;
  /** Set for admins only. */
  grant_count?: number;
};

const actor = (ctx: Ctx): Actor => ctx.user as Actor;

/** Admins see how many groups may use each model; nobody else does. */
const grantCount = (sql: SQL, a: Actor) =>
  isAdmin(a)
    ? sql`, (SELECT count(*)::int FROM model_grants g WHERE g.model_id = m.id) AS grant_count`
    : sql``;

/** Reads a model the actor may use (404 otherwise). */
async function readable(ctx: Ctx): Promise<string> {
  const id = modelId(ctx.params);
  await requireModel(ctx.deps.sql, actor(ctx), id);
  return id;
}

type BindingRow = {
  model_id: string;
  alias: string;
  source_id: string;
  saved_fp: string;
  source_name: string;
  source_location: "data" | "uploads" | "postgres";
  source_path: string;
  source_status: string;
  current_fp: string | null;
};

function changesOf(bindings: BindingRow[]): SourceChange[] {
  const out: SourceChange[] = [];
  for (const b of bindings) {
    const base = { alias: b.alias, sourceId: b.source_id };
    if (b.source_status === "missing") out.push({ ...base, reason: "missing" });
    else if (b.source_status === "error") out.push({ ...base, reason: "error" });
    else if (b.source_status === "pending") out.push({ ...base, reason: "not_ready" });
    else if (b.current_fp !== null && b.current_fp !== b.saved_fp)
      out.push({ ...base, reason: "schema_changed" });
  }
  return out;
}

const versionSources = (bindings: BindingRow[]): VersionSource[] =>
  bindings.map((b) => ({
    alias: b.alias,
    sourceId: b.source_id,
    sourceName: b.source_name,
    fingerprint: b.saved_fp,
    sourceLocation: b.source_location,
    sourcePath: b.source_path,
  }));

function summary(m: ModelRow, bindings: BindingRow[]): ModelSummary {
  return {
    id: m.id,
    name: m.name,
    description: m.description,
    currentVersion: m.current_version,
    status: changesOf(bindings).length ? "needs_review" : "ok",
    sources: versionSources(bindings),
    ...(m.grant_count === undefined ? {} : { grantCount: m.grant_count }),
    createdAt: new Date(m.created_at).toISOString(),
    updatedAt: new Date(m.updated_at).toISOString(),
  };
}

async function bindingsFor(q: Tx, modelId: string, version: number): Promise<BindingRow[]> {
  return q`SELECT v.model_id, v.alias, v.source_id, v.fingerprint AS saved_fp, s.name AS source_name, s.location::text AS source_location, s.relative_path AS source_path,
                  s.status::text AS source_status, s.fingerprint AS current_fp
           FROM model_version_sources v JOIN sources s ON s.id = v.source_id
           WHERE v.model_id = ${modelId} AND v.version = ${version} ORDER BY v.alias`;
}

async function versionOf(q: Tx, id: string, version: number) {
  const [v]: {
    definition: unknown;
    inference_review: unknown;
    created_at: Date;
    created_by: string | null;
  }[] = await q`
    SELECT mv.definition, mv.inference_review, mv.created_at, u.display_name AS created_by FROM model_versions mv
    LEFT JOIN users u ON u.id = mv.created_by WHERE mv.model_id = ${id} AND mv.version = ${version}`;
  if (!v) return null;
  const bindings = await bindingsFor(q, id, version);
  return {
    bindings,
    version: {
      version,
      definition: parseJson<ModelDefinition>(v.definition) as ModelDefinition,
      review: parseJson<InferenceReview>(v.inference_review) ?? undefined,
      sources: versionSources(bindings),
      createdBy: v.created_by,
      createdAt: new Date(v.created_at).toISOString(),
    },
  };
}

/** A version as the caller may see it: without fields hidden from them. */
async function visibleVersion<V extends { version: number; definition: ModelDefinition }>(
  q: Tx,
  a: Actor,
  id: string,
  v: V & { review?: InferenceReview },
) {
  const access = await rowAccess(q, a.id, id, v.version);
  const { definition, hidden, masked } = visibleModel(v.definition, access.columns);
  // Inference reasons name other columns, hidden ones among them.
  const plain = <T extends { inference?: unknown }>(items: T[]): T[] =>
    items.map(({ inference: _, ...item }) => item as T);
  const shown: ModelDefinition = access.columns.hidden.length
    ? {
        ...definition,
        tables: plain(definition.tables),
        dimensions: plain(definition.dimensions),
        measures: plain(definition.measures),
        joins: plain(definition.joins),
        hierarchies: plain(definition.hierarchies),
      }
    : definition;
  const limited = access.columns.hidden.length + access.columns.masked.length > 0;
  return {
    access,
    // The review lists every column that was offered, whether or not a field uses it.
    version: { ...v, definition: shown, review: limited ? undefined : v.review },
    columnScope: hidden.size || masked.size ? { masked: [...masked].sort() } : undefined,
  };
}

async function detail(q: Tx, a: Actor, id: string) {
  const [m]: ModelRow[] = await q`SELECT m.* ${grantCount(q, a)} FROM models m WHERE m.id = ${id}`;
  if (!m) throw errors.notFound("Model not found");
  const v = await versionOf(q, id, m.current_version);
  if (!v) throw errors.notFound("Model not found");
  const { access, version, columnScope } = await visibleVersion(q, a, id, v.version);
  const changes = changesOf(v.bindings);
  let problems: Problem[] = [];
  if (changes.length) {
    const rows: SourceWithCatalogRow[] = await q`
      SELECT s.*, c.catalog, c.stats FROM sources s LEFT JOIN source_catalogs c ON c.source_id = s.id
      WHERE s.id IN ${q(v.bindings.map((b) => b.source_id))}`;
    const catalogs: SourceCatalogs = {};
    for (const b of v.bindings) {
      const r = rows.find((x) => x.id === b.source_id);
      const c = r ? catalogOf(r) : null;
      if (c?.catalog) catalogs[b.alias] = { catalog: c.catalog, stats: c.stats };
    }
    problems = validate(version.definition, catalogs).filter((p) => p.code !== "unreviewed");
  }
  return {
    model: summary(m, v.bindings),
    version,
    changes,
    problems,
    ...(access.restricted ? { rowScope: access.scope } : {}),
    ...(columnScope ? { columnScope } : {}),
  };
}

export function modelRoutes(handler: Handler) {
  return {
    "/api/models/draft": {
      POST: handler({ access: "admin", body: DraftRequestSchema }, async (ctx, body) => {
        const { sql } = ctx.deps;
        const rows: { id: string; name: string }[] = await sql`
          SELECT id, name FROM sources WHERE id IN ${sql(body.sources.map((s) => s.sourceId))}`;
        const taken = new Set(body.sources.flatMap((s) => (s.alias ? [s.alias] : [])));
        const bindings: ModelSourceBinding[] = body.sources.map((s) => {
          if (s.alias) return { alias: s.alias, sourceId: s.sourceId };
          const name = rows.find((r) => r.id === s.sourceId)?.name ?? "source";
          const alias = uniqueAlias(defaultAlias(name), taken);
          taken.add(alias);
          return { alias, sourceId: s.sourceId };
        });
        const { catalogs, stamps } = await readySources(sql, bindings, false);
        return initialDraft(catalogs, stamps);
      }),
    },

    "/api/models/refresh": {
      POST: handler(
        { access: "admin", body: RefreshModelRequestSchema },
        async ({ deps: { sql } }, body) => {
          return sql.begin(async (tx) => {
            let history: StoredDefinition[] = [];
            if (body.base) {
              const { modelId, expectedVersion } = body.base;
              const [m]: ModelRow[] =
                await tx`SELECT * FROM models WHERE id = ${modelId} FOR SHARE`;
              if (!m) throw errors.notFound("Model not found");
              if (m.current_version !== expectedVersion) throw versionConflict(m.current_version);
              history = await historyOf(tx, modelId);
            }
            const { catalogs, stamps } = await readySources(tx, body.sources, false);
            return reconcileInference({
              draft: body.definition,
              sources: body.sources,
              catalogs,
              stamps,
              review: body.review ?? history[0]?.review,
              previousSources: body.previousSources,
              history,
              base: history[0],
            });
          });
        },
      ),
    },

    "/api/models": {
      GET: handler({ access: "viewer" }, async (ctx) => {
        const { sql } = ctx.deps;
        const a = actor(ctx);
        const models: ModelRow[] = await sql`
          SELECT m.* ${grantCount(sql, a)} FROM models m
          WHERE m.id IN (${usableModels(sql, a)}) ORDER BY m.name`;
        const bindings: BindingRow[] = await sql`
          SELECT v.model_id, v.alias, v.source_id, v.fingerprint AS saved_fp, s.name AS source_name, s.location::text AS source_location, s.relative_path AS source_path,
                 s.status::text AS source_status, s.fingerprint AS current_fp
          FROM models m JOIN model_version_sources v ON v.model_id = m.id AND v.version = m.current_version
          JOIN sources s ON s.id = v.source_id ORDER BY v.alias`;
        return {
          models: models.map((m) =>
            summary(
              m,
              bindings.filter((b) => b.model_id === m.id),
            ),
          ),
        };
      }),
      POST: handler({ access: "admin", body: CreateModelRequestSchema }, async (ctx, body) => {
        const { sql } = ctx.deps;
        try {
          checkWriteFeatures(body.writeFeatures, body.definition, undefined, "model");
          const id = await sql.begin(async (tx) => {
            await lockRowSecurity(tx);
            const [m]: ModelRow[] = await tx`
              INSERT INTO models (name, description, current_version, created_by)
              VALUES (${body.name}, ${body.description ?? null}, 1, ${ctx.user?.id ?? null}) RETURNING *`;
            const modelId = (m as ModelRow).id;
            await insertVersion(tx, modelId, 1, body, ctx.user?.id ?? null);
            await ctx.audit(tx, {
              action: "model.create",
              target: { type: "model", id: modelId, name: body.name },
              details: { version: 1 },
            });
            return modelId;
          });
          return json(await detail(sql, actor(ctx), id), { status: 201 });
        } catch (err) {
          if (isUniqueViolation(err))
            throw errors.conflict("A model with that name already exists");
          throw err;
        }
      }),
    },

    "/api/models/:id": {
      GET: handler({ access: "viewer" }, async (ctx) =>
        detail(ctx.deps.sql, actor(ctx), await readable(ctx)),
      ),
      PUT: handler({ access: "admin", body: UpdateModelRequestSchema }, async (ctx, body) => {
        const id = modelId(ctx.params);
        const { sql } = ctx.deps;
        // These decide row security, which is the admin scope's.
        if (
          (body.confirmRowRules || body.acknowledgeOverlap) &&
          !scopeAllows(ctx.tokenScopes, "admin:write")
        )
          throw errors.forbidden("Row security decisions need an API token with admin:write");
        try {
          await sql.begin(async (tx) => {
            await lockRowSecurity(tx);
            const [m]: ModelRow[] = await tx`SELECT * FROM models WHERE id = ${id} FOR UPDATE`;
            if (!m) throw errors.notFound("Model not found");
            if (m.current_version !== body.expectedVersion)
              throw versionConflict(m.current_version);
            // Rules must still name this version's dimensions, with the same bindings (D9).
            const rebound = await guardRules(
              tx,
              id,
              body.definition,
              body.confirmRowRules ?? [],
              ctx.user?.id ?? null,
            );
            const pruned = await pruneOpenTables(tx, id, body.definition, ctx.user?.id ?? null);
            const history = await historyOf(tx, id);
            checkWriteFeatures(
              body.writeFeatures,
              body.definition,
              history[0]?.definition,
              "model",
            );
            const previous = history[0]?.sources ?? [];
            const renamed = body.sources.flatMap((b) => {
              const p = previous.find((x) => x.sourceId === b.sourceId);
              return p && p.alias !== b.alias
                ? [
                    {
                      code: "alias_changed",
                      message: `Alias "${p.alias}" can't be renamed to "${b.alias}"`,
                    },
                  ]
                : [];
            });
            if (renamed.length) throw problemsError("Aliases can't change", renamed);
            const next = m.current_version + 1;
            await insertVersion(tx, id, next, body, ctx.user?.id ?? null, history);
            await tx`UPDATE models SET name = ${body.name}, description = ${body.description ?? null},
                     current_version = ${next}, updated_at = now() WHERE id = ${id}`;
            const acked = await guardOverlaps(
              tx,
              id,
              body.acknowledgeOverlap,
              ctx.user?.id ?? null,
            );
            const changes = fieldChanges({ name: m.name }, { name: body.name });
            await ctx.audit(tx, {
              action: "model.update",
              target: { type: "model", id, name: body.name },
              details: {
                version: next,
                ...(changes && { changes }),
                descriptionChanged: (m.description ?? null) !== (body.description ?? null),
                ...overlapDetails(id, acked),
              },
            });
            // Row security the save moved along is a change of access in its own right.
            for (const r of rebound)
              await ctx.audit(tx, {
                action: "model.row_rule_save",
                target: { type: "model", id, name: body.name },
                details: { group: r.group, modelSaved: true, rebound: r.dimensions },
              });
            if (pruned)
              await ctx.audit(tx, {
                action: "model.row_security",
                target: { type: "model", id, name: body.name },
                details: {
                  modelSaved: true,
                  changes: listChanges("openTables", pruned.from, pruned.to),
                },
              });
          });
        } catch (err) {
          if (isUniqueViolation(err))
            throw errors.conflict("A model with that name already exists");
          throw err;
        }
        return detail(sql, actor(ctx), id);
      }),
      DELETE: handler({ access: "admin" }, async (ctx) => {
        const id = modelId(ctx.params);
        const inUse = (n: number) =>
          new HttpError(
            409,
            "model_in_use",
            `${n} report${n === 1 ? " uses" : "s use"} this model; delete ${n === 1 ? "it" : "them"} first`,
            { reports: n },
          );
        try {
          await ctx.deps.sql.begin(async (tx) => {
            const [m]: { name: string }[] = await tx`
              SELECT name::text AS name FROM models WHERE id = ${id} FOR UPDATE`;
            if (!m) throw errors.notFound("Model not found");
            const [{ n } = { n: 0 }]: { n: number }[] = await tx`
              SELECT count(*)::int AS n FROM reports WHERE model_id = ${id}`;
            if (n > 0) throw inUse(n);
            await tx`DELETE FROM models WHERE id = ${id}`;
            await ctx.audit(tx, {
              action: "model.delete",
              target: { type: "model", id, name: m.name },
            });
          });
        } catch (err) {
          const e = err as { errno?: string; code?: string };
          if (e?.errno === "23503" || e?.code === "23503") {
            const [{ n } = { n: 0 }]: { n: number }[] = await ctx.deps.sql`
              SELECT count(*)::int AS n FROM reports WHERE model_id = ${id}`;
            throw inUse(n);
          }
          throw err;
        }
      }),
    },

    "/api/models/:id/versions": {
      GET: handler({ access: "viewer" }, async (ctx) => {
        const id = await readable(ctx);
        const rows: { version: number; created_by: string | null; created_at: Date }[] = await ctx
          .deps.sql`
          SELECT mv.version, u.display_name AS created_by, mv.created_at FROM model_versions mv
          LEFT JOIN users u ON u.id = mv.created_by WHERE mv.model_id = ${id} ORDER BY mv.version DESC`;
        if (!rows.length) throw errors.notFound("Model not found");
        return {
          versions: rows.map((r) => ({
            version: r.version,
            createdBy: r.created_by,
            createdAt: new Date(r.created_at).toISOString(),
          })),
        };
      }),
    },

    "/api/models/:id/versions/:n": {
      GET: handler({ access: "viewer" }, async (ctx) => {
        const id = await readable(ctx);
        const n = Number(ctx.params.n);
        if (!Number.isInteger(n) || n < 1) throw errors.notFound("Version not found");
        const { sql } = ctx.deps;
        const a = actor(ctx);
        const v = await versionOf(sql, id, n);
        if (!v) throw errors.notFound("Version not found");
        if (isAdmin(a)) return { version: v.version };
        const { version } = await visibleVersion(sql, a, id, v.version);
        // An older version may name sources the caller can't browse; list only the ones they can.
        const ids = v.version.sources.map((s) => s.sourceId);
        const seen = new Set(
          ids.length
            ? (
                await sql`SELECT id FROM sources WHERE id IN ${sql(ids)}
                  AND id IN (${usableSources(sql, a)})`
              ).map((r: { id: string }) => r.id)
            : [],
        );
        return {
          version: { ...version, sources: version.sources.filter((s) => seen.has(s.sourceId)) },
        };
      }),
    },
  };
}
