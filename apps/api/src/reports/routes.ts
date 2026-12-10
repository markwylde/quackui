import { kindOfType } from "@quackui/catalog/validate";
import {
  calculationChangeProblems,
  type MeasureKinds,
  reportFieldIndex,
  searchReport,
  searchWords,
  validateReport,
} from "@quackui/report";
import { validateChartOptionPaths } from "@quackui/report/chart-option-paths";
import { validateChartOptionsForWrite } from "@quackui/report/chart-option-write";
import {
  type Catalog,
  CHART_TEMPLATES,
  CHART_TYPES,
  CHART_WRITE_VERSION,
  CreateReportRequestSchema,
  DuplicateReportRequestSchema,
  defaultChartConfig,
  defaultDefinition,
  isDataBlock,
  MAX_REPORT_SEARCH,
  type ModelDefinition,
  MoveReportRequestSchema,
  type ReportDefinition,
  ReportDefinitionReadSchema,
  type ReportDetail,
  type ReportProblem,
  type ReportSummary,
  SetReportTagsRequestSchema,
  UpdateReportRequestSchema,
  unsupportedChart,
} from "@quackui/shared";
import type { SQL } from "bun";
import { hiddenFieldProblems } from "../access/columns.ts";
import {
  type Actor,
  canUseModel,
  EDIT,
  folderLevel,
  permissionOf,
  privateRoot,
  reportLevels,
  requireFolder,
  requireReport,
} from "../access/index.ts";
import { rowAccess } from "../access/rows.ts";
import { changesOf, listChanges } from "../audit/record.ts";
import { type Ctx, errors, type Handler, HttpError, json } from "../http.ts";
import { parseJson, UUID_RE } from "../sources/repo.ts";
import { checkWriteFeatures } from "../write-features.ts";
import { copyImages, imageProblems } from "./images.ts";
import { keepRevision, keepRevisionIfMissing } from "./revisions.ts";

type ReportRow = {
  id: string;
  name: string;
  description: string | null;
  model_id: string;
  model_name: string;
  model_version: number;
  folder_id: string;
  folder_name: string;
  lvl: number;
  definition: unknown;
  revision: number;
  created_by: string | null;
  created_by_name: string | null;
  created_at: Date;
  updated_by: string | null;
  updated_by_name: string | null;
  updated_at: Date;
  tags: string[] | null;
  favourite: boolean;
};

export const pgCode = (err: unknown) => {
  const e = err as { errno?: string; code?: string };
  return e?.errno ?? e?.code;
};

export const nameTaken = () =>
  new HttpError(409, "name_taken", "A report with that name already exists in that folder");

export const actor = (ctx: Ctx): Actor => ctx.user as Actor;

export function reportId(params: Record<string, string>): string {
  const id = params.id ?? "";
  if (!UUID_RE.test(id)) throw errors.notFound("Report not found");
  return id.toLowerCase();
}

export const person = (id: string | null, name: string | null) =>
  id ? { id, displayName: name ?? "" } : null;

function definitionOf(row: ReportRow): ReportDefinition {
  return ReportDefinitionReadSchema.parse(parseJson(row.definition));
}

function checkStoredChartCompatibility(definition: unknown) {
  const stored = definition as { blocks?: unknown[] } | null;
  if (Array.isArray(stored?.blocks) && stored.blocks.some(unsupportedChart)) {
    throw new HttpError(
      409,
      "unsupported_chart",
      "Reload or upgrade the editor to save this report’s chart settings",
    );
  }
}

function usesChartSettings(definition: unknown): boolean {
  if (!definition || typeof definition !== "object" || !("blocks" in definition)) return false;
  if (!Array.isArray(definition.blocks)) return false;
  return definition.blocks.some(
    (block) =>
      block?.type === "chart" &&
      (block.chartConfig !== undefined ||
        (block.chart !== undefined && !(CHART_TYPES as readonly string[]).includes(block.chart))),
  );
}

function checkChartWriteVersion(
  version: number | undefined,
  definition: ReportDefinition,
  previous?: unknown,
) {
  if (version === CHART_WRITE_VERSION) return;
  if (version !== undefined || usesChartSettings(definition) || usesChartSettings(previous)) {
    throw new HttpError(
      409,
      "chart_write_version",
      "Reload or upgrade the editor to save this report’s chart settings",
      { chartWriteVersion: CHART_WRITE_VERSION },
    );
  }
}

function withChartDefaults(
  definition: ReportDefinition,
  version: number | undefined,
  previous?: unknown,
): ReportDefinition {
  if (version !== CHART_WRITE_VERSION) return definition;
  const existing = parseJson<{ blocks?: { id: string; type: string }[] }>(previous);
  const existingChartIds = new Set(
    existing?.blocks?.filter((block) => block.type === "chart").map((block) => block.id),
  );
  return {
    ...definition,
    blocks: definition.blocks.map((block) =>
      block.type === "chart" && !block.chartConfig && !existingChartIds.has(block.id)
        ? { ...block, chartConfig: defaultChartConfig() }
        : block,
    ),
  };
}

function summary(row: ReportRow): ReportSummary {
  const def = parseJson<{ blocks?: unknown[] }>(row.definition);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    model: { id: row.model_id, name: row.model_name },
    folder: { id: row.folder_id, name: row.folder_name },
    permission: permissionOf(row.lvl),
    blockCount: def?.blocks?.length ?? 0,
    revision: row.revision,
    createdBy: person(row.created_by, row.created_by_name),
    createdAt: row.created_at.toISOString(),
    updatedBy: person(row.updated_by, row.updated_by_name),
    updatedAt: row.updated_at.toISOString(),
    tags: row.tags ?? [],
    favourite: !!row.favourite,
  };
}

/** Reports the actor can view, with their level on each. */
const SELECT = (sql: SQL, a: Actor) => sql`
  SELECT r.*, m.name AS model_name, m.current_version AS model_version, ra.lvl,
         f.name::text AS folder_name,
         cu.display_name AS created_by_name, uu.display_name AS updated_by_name,
         EXISTS (SELECT 1 FROM report_favourites fav
                 WHERE fav.report_id = r.id AND fav.user_id = ${a.id}) AS favourite
  FROM reports r JOIN ${reportLevels(sql, a)} ra ON ra.id = r.id
  JOIN models m ON m.id = r.model_id JOIN folders f ON f.id = r.folder_id
  LEFT JOIN users cu ON cu.id = r.created_by LEFT JOIN users uu ON uu.id = r.updated_by`;

export async function detail(sql: SQL, a: Actor, id: string): Promise<{ report: ReportDetail }> {
  const [row]: ReportRow[] = await sql`${SELECT(sql, a)} WHERE r.id = ${id}`;
  if (!row) throw errors.notFound("Report not found");
  return {
    report: { ...summary(row), definition: definitionOf(row), modelVersion: row.model_version },
  };
}

/**
 * Measure column kinds from the version's source catalogs, so formulas over Min or Max of a
 * text or date column type-check as they will run. Sources without a catalog are left out.
 */
export async function measureKinds(
  tx: SQL,
  modelId: string,
  version: number,
  model: ModelDefinition,
): Promise<MeasureKinds> {
  const rows: { alias: string; catalog: unknown }[] = await tx`
    SELECT b.alias, c.catalog FROM model_version_sources b
    LEFT JOIN source_catalogs c ON c.source_id = b.source_id
    WHERE b.model_id = ${modelId} AND b.version = ${version}`;
  const byAlias = new Map(rows.map((r) => [r.alias, parseJson<Catalog>(r.catalog)]));
  return measureKindsOf(model, (alias) => byAlias.get(alias));
}

/** Measure column kinds from source catalogs already at hand. */
export function measureKindsOf(
  model: ModelDefinition,
  catalogOf: (alias: string) => Catalog | null | undefined,
): MeasureKinds {
  const kinds: MeasureKinds = {};
  for (const ms of model.measures) {
    if (ms.column === null) continue;
    const table = catalogOf(ms.table.alias)?.tables.find(
      (t) => t.schema === ms.table.schema && t.name === ms.table.table,
    );
    const col = table?.columns.find((c) => c.name === ms.column);
    if (col) kinds[ms.id] = kindOfType(col.type);
  }
  return kinds;
}

/**
 * Lock the model row (FOR SHARE, so model saves and deletes wait for us) and validate the
 * definition against its current version.
 */
export async function checkAgainstModel(
  tx: SQL,
  modelId: string,
  def: ReportDefinition,
  /** The report being saved, whose images its blocks may use; null when creating one. */
  reportId: string | null,
  /** The stored definition on update: in-use calculations keep their role and type. */
  previous?: Pick<ReportDefinition, "calculations">,
  /** Who saves: they can't add fields hidden from them. */
  actor?: Actor,
) {
  const [m]: { current_version: number }[] = await tx`
    SELECT current_version FROM models WHERE id = ${modelId} FOR SHARE`;
  if (!m) throw errors.notFound("Model not found");
  const [v]: { definition: unknown }[] = await tx`
    SELECT definition FROM model_versions WHERE model_id = ${modelId} AND version = ${m.current_version}`;
  const model = parseJson<ModelDefinition>(v?.definition);
  if (!model) throw new Error(`model ${modelId} has no current version`);
  const kinds = await measureKinds(tx, modelId, m.current_version, model);
  if (actor) {
    const { columns } = await rowAccess(tx, actor.id, modelId);
    const hidden = hiddenFieldProblems(def, previous ?? null, model, columns);
    if (hidden.length)
      throw new HttpError(400, "invalid_report", "The report doesn't fit its model", {
        problems: hidden,
      });
  }
  const problems = [
    ...reportProblems(def, model, kinds),
    // Drill-through can't send readers back to the report they're in.
    ...def.blocks.flatMap((b): ReportProblem[] =>
      isDataBlock(b) &&
      b.drillThrough &&
      "report" in b.drillThrough &&
      b.drillThrough.report === reportId
        ? [
            {
              blockId: b.id,
              code: "drill_through",
              message: "Drill-through can't open its own report",
            },
          ]
        : [],
    ),
    ...calculationChangeProblems(previous, def, model, kinds),
    ...(await imageProblems(tx, reportId, def)),
  ];
  if (problems.length)
    throw new HttpError(400, "invalid_report", "The report doesn't fit its model", { problems });
}

/** What keeps a definition from fitting a model version: fields and formulas, then chart options. */
export function reportProblems(
  def: ReportDefinition,
  model: ModelDefinition,
  kinds: MeasureKinds,
): ReportProblem[] {
  const problems = validateReport(def, model, kinds);
  const fields = reportFieldIndex(model, def, kinds);
  for (const block of def.blocks) {
    if (block.type !== "chart" || !block.chartConfig?.overrides) continue;
    const { series } = CHART_TEMPLATES[block.chart];
    const allowed = series === "barLine" ? ["bar", "line"] : [series];
    const paths = validateChartOptionPaths(block.chartConfig.overrides, allowed);
    const issues = paths.length
      ? paths
      : validateChartOptionsForWrite(block, (field) => fields.get(field)?.label);
    for (const { path, message } of issues) {
      problems.push({
        blockId: block.id,
        code: "invalid_chart_option",
        message: `${path} ${message}`,
      });
    }
  }
  return problems;
}

/** Holds a folder row so it can't be deleted until this transaction ends. */
async function holdFolder(tx: SQL, folderId: string) {
  const [f] = await tx`SELECT 1 FROM folders WHERE id = ${folderId} FOR KEY SHARE`;
  if (!f) throw errors.notFound("Folder not found");
}

/** A folder's name, for audit details. */
async function folderName(tx: SQL, id: string): Promise<string | null> {
  const [f]: { name: string }[] = await tx`SELECT name::text AS name FROM folders WHERE id = ${id}`;
  return f?.name ?? null;
}

/** A folder the actor may create reports in (404 hidden, 403 view only). */
async function targetFolder(sql: SQL, a: Actor, folderId: string | undefined): Promise<string> {
  if (!folderId) return privateRoot(sql, a.id);
  const id = folderId.toLowerCase();
  await requireFolder(sql, a, id, "edit", "You need edit on that folder to put reports in it");
  return id;
}

export type NewReport = {
  name: string;
  description: string | null;
  modelId: string;
  folderId: string;
  /** Checked for write version and features and given chart defaults by the caller. */
  definition: ReportDefinition;
  /** The id to give it (definitions import allocates ids up front); a new one when absent. */
  id?: string;
};

/**
 * Creates a report in `tx`. The caller has checked the actor may use the model and fill the
 * folder. Shared by the route and definitions import (models-reports-as-code D4).
 */
export async function createReportTx(tx: SQL, ctx: Ctx, input: NewReport): Promise<string> {
  const a = actor(ctx);
  await holdFolder(tx, input.folderId);
  await checkAgainstModel(tx, input.modelId, input.definition, input.id ?? null, undefined, a);
  const [r]: { id: string }[] = await tx`
    INSERT INTO reports (id, name, description, model_id, folder_id, definition, created_by, updated_by)
    VALUES (${input.id ?? crypto.randomUUID()}, ${input.name}, ${input.description}, ${input.modelId},
      ${input.folderId}, ${JSON.stringify(input.definition)}::jsonb, ${a.id}, ${a.id})
    RETURNING id`;
  const created = (r as { id: string }).id;
  await keepRevision(tx, created, ctx.deps.config.reportRevisions);
  await ctx.audit(tx, {
    action: "report.create",
    target: { type: "report", id: created, name: input.name },
    details: { folder: await folderName(tx, input.folderId) },
  });
  return created;
}

export type ReportChange = {
  name: string;
  description: string | null;
  definition: ReportDefinition;
  revision: number;
  chartWriteVersion?: number;
  writeFeatures?: string[];
  /** Save charts exactly as given: no chart defaults (definitions import). */
  keepCharts?: boolean;
};

/** Saves a new revision of a report in `tx`, checking the actor may edit it. */
export async function updateReportTx(
  tx: SQL,
  ctx: Ctx,
  id: string,
  body: ReportChange,
): Promise<void> {
  const a = actor(ctx);
  const [r]: {
    model_id: string;
    revision: number;
    definition: unknown;
    name: string;
    description: string | null;
  }[] = await tx`
    SELECT model_id, revision, definition, name::text AS name, description FROM reports WHERE id = ${id} FOR UPDATE`;
  if (!r) throw errors.notFound("Report not found");
  // Again under the row lock, so a move or revoke that committed first wins.
  await requireReport(tx, a, id, "edit");
  // An editor that can't round-trip a feature is told so before anything else.
  checkWriteFeatures(body.writeFeatures, body.definition, parseJson(r.definition));
  if (r.revision !== body.revision) {
    throw new HttpError(
      409,
      "stale_revision",
      `This report was changed by someone else (now at revision ${r.revision}); reload it and try again`,
      { revision: r.revision },
    );
  }
  const previous = parseJson(r.definition);
  checkStoredChartCompatibility(previous);
  if (!body.keepCharts) checkChartWriteVersion(body.chartWriteVersion, body.definition, previous);
  const definition = body.keepCharts
    ? body.definition
    : withChartDefaults(body.definition, body.chartWriteVersion, previous);
  await checkAgainstModel(
    tx,
    r.model_id,
    definition,
    id,
    (previous ?? undefined) as Pick<ReportDefinition, "calculations"> | undefined,
    a,
  );
  await keepRevisionIfMissing(tx, id);
  await tx`
    UPDATE reports SET name = ${body.name}, description = ${body.description},
      definition = ${JSON.stringify(definition)}::jsonb, revision = revision + 1,
      updated_by = ${ctx.user?.id ?? null}, updated_at = now()
    WHERE id = ${id}`;
  await keepRevision(tx, id, ctx.deps.config.reportRevisions);
  const changes = changesOf({ name: r.name }, { name: body.name });
  await ctx.audit(tx, {
    action: "report.update",
    target: { type: "report", id, name: body.name },
    details: {
      revision: r.revision + 1,
      contentChanged: !Bun.deepEquals(previous, definition),
      descriptionChanged: (r.description ?? null) !== (body.description ?? null),
      ...(changes && { changes }),
    },
  });
}

/** Sets a report's tags in `tx`: no revision; recorded as `report.tags` when they change. */
export async function setTagsTx(
  tx: SQL,
  ctx: Ctx,
  id: string,
  tags: string[],
  expected?: string[],
): Promise<void> {
  const [r]: { name: string; tags: string[] | null }[] = await tx`
    SELECT name::text AS name, tags FROM reports WHERE id = ${id} FOR UPDATE`;
  if (!r) throw errors.notFound("Report not found");
  // Again under the row lock, so a move or revoke that committed first wins.
  await requireReport(tx, actor(ctx), id, "edit", "You can't change this report's tags");
  // Someone else changed the tags since the caller read them: don't drop their change.
  if (expected && !Bun.deepEquals(expected, r.tags ?? []))
    throw new HttpError(
      409,
      "stale_tags",
      "Someone else changed this report's tags; check them and try again",
      { tags: r.tags ?? [] },
    );
  const changes = listChanges("tags", r.tags ?? [], tags);
  if (!changes) return;
  // Tags are not part of the definition: no revision, and Last saved stays as it was.
  await tx`UPDATE reports SET tags = ${tags}::text[] WHERE id = ${id}`;
  await ctx.audit(tx, {
    action: "report.tags",
    target: { type: "report", id, name: r.name },
    details: { changes },
  });
}

export function reportRoutes(handler: Handler) {
  return {
    "/api/reports": {
      GET: handler({ access: "viewer" }, async (ctx) => {
        const { sql } = ctx.deps;
        const params = new URL(ctx.req.url).searchParams;
        const folderId = params.get("folderId");
        if (folderId && !UUID_RE.test(folderId)) throw errors.badRequest("Bad folderId");
        const q = params.get("q") ?? "";
        if (q.length > MAX_REPORT_SEARCH)
          throw errors.badRequest(`Search for at most ${MAX_REPORT_SEARCH} characters`);
        const where = folderId ? sql`WHERE r.folder_id = ${folderId.toLowerCase()}` : sql``;
        const rows: ReportRow[] = await sql`
          ${SELECT(sql, actor(ctx))} ${where} ORDER BY r.updated_at DESC, r.name`;
        if (!searchWords(q).length) return { reports: rows.map(summary) };
        // Only reports the caller can view were read, so a search can't reveal hidden ones.
        const reports: ReportSummary[] = [];
        for (const row of rows) {
          const match = searchReport(q, {
            name: row.name,
            description: row.description,
            tags: row.tags ?? [],
            definition: parseJson(row.definition),
          });
          if (match) reports.push({ ...summary(row), match });
        }
        return { reports };
      }),
      POST: handler({ access: "editor", body: CreateReportRequestSchema }, async (ctx, body) => {
        const { sql } = ctx.deps;
        const modelId = body.modelId.toLowerCase();
        const submitted = body.definition ?? defaultDefinition();
        checkChartWriteVersion(body.chartWriteVersion, submitted);
        checkWriteFeatures(body.writeFeatures, submitted);
        const a = actor(ctx);
        if (!(await canUseModel(sql, a, modelId))) throw errors.notFound("Model not found");
        const folderId = await targetFolder(sql, a, body.folderId);
        try {
          const id = await sql.begin((tx) =>
            createReportTx(tx, ctx, {
              name: body.name,
              description: body.description ?? null,
              modelId,
              folderId,
              definition: withChartDefaults(submitted, body.chartWriteVersion),
            }),
          );
          return json(await detail(sql, a, id), { status: 201 });
        } catch (err) {
          if (pgCode(err) === "23505") throw nameTaken();
          if (pgCode(err) === "23503") throw errors.notFound("Model not found");
          throw err;
        }
      }),
    },

    "/api/reports/:id": {
      GET: handler({ access: "viewer" }, async (ctx) =>
        detail(ctx.deps.sql, actor(ctx), reportId(ctx.params)),
      ),
      PUT: handler({ access: "editor", body: UpdateReportRequestSchema }, async (ctx, body) => {
        const id = reportId(ctx.params);
        const { sql } = ctx.deps;
        const a = actor(ctx);
        await requireReport(sql, a, id, "edit");
        try {
          await sql.begin(async (tx) => {
            await updateReportTx(tx, ctx, id, {
              name: body.name,
              description: body.description ?? null,
              definition: body.definition,
              revision: body.revision,
              chartWriteVersion: body.chartWriteVersion,
              writeFeatures: body.writeFeatures,
            });
          });
        } catch (err) {
          if (pgCode(err) === "23505") throw nameTaken();
          throw err;
        }
        return detail(sql, a, id);
      }),
      DELETE: handler({ access: "editor" }, async (ctx) => {
        const id = reportId(ctx.params);
        const { sql, runs, schedules } = ctx.deps;
        await requireReport(sql, actor(ctx), id, "edit");
        const gone = await sql.begin(async (tx) => {
          await tx`SELECT 1 FROM reports WHERE id = ${id} FOR UPDATE`;
          await requireReport(tx, actor(ctx), id, "edit");
          const scheduleIds: { id: string }[] = await tx`
            SELECT id FROM report_schedules WHERE report_id = ${id}`;
          const runIds: { id: string }[] = await tx`
            SELECT id FROM report_runs WHERE report_id = ${id} AND status IN ('queued', 'running')`;
          const rows: { name: string }[] = await tx`
            DELETE FROM reports WHERE id = ${id} RETURNING name::text AS name`;
          if (!rows.length) throw errors.notFound("Report not found");
          await ctx.audit(tx, {
            action: "report.delete",
            target: { type: "report", id, name: rows[0]?.name },
            details: { schedules: scheduleIds.length },
          });
          return { schedules: scheduleIds.map((r) => r.id), runs: runIds.map((r) => r.id) };
        });
        // After commit: stop the runs here and drop the cron entries (reconcile repairs failures).
        runs.abortRuns(gone.runs);
        await schedules.unregister(gone.schedules);
      }),
    },

    "/api/reports/:id/duplicate": {
      POST: handler(
        { access: "editor", body: DuplicateReportRequestSchema, allowEmptyBody: true },
        async (ctx, body) => {
          const id = reportId(ctx.params);
          const { sql } = ctx.deps;
          const a = actor(ctx);
          const src = await requireReport(sql, a, id, "view");
          const [row]: {
            name: string;
            description: string | null;
            definition: unknown;
            tags: string[] | null;
          }[] =
            // Read with the access check in one statement, so a move just now can't leak a newer copy.
            await sql`SELECT r.name::text AS name, r.description, r.definition, r.tags FROM reports r
              JOIN ${reportLevels(sql, a)} ra ON ra.id = r.id WHERE r.id = ${id}`;
          if (!row) throw errors.notFound("Report not found");
          // Default: the original's folder when the caller can edit it, else their My reports.
          const folderId = body.folderId
            ? await targetFolder(sql, a, body.folderId)
            : (await folderLevel(sql, a, src.folder_id)) >= EDIT
              ? src.folder_id
              : await privateRoot(sql, a.id);
          const base = `${row.name} (copy`;
          const taken = new Set(
            (
              await sql`SELECT lower(name::text) AS n FROM reports WHERE folder_id = ${folderId}
                AND model_id = ${src.model_id} AND lower(name::text) LIKE ${`${base.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`}`
            ).map((r: { n: string }) => r.n),
          );
          for (let n = 1, tries = 0; tries < 5; n++) {
            const name = n === 1 ? `${base})` : `${base} ${n})`;
            if (taken.has(name.toLowerCase())) continue;
            tries++;
            try {
              const newId = await sql.begin(async (tx) => {
                await holdFolder(tx, folderId);
                const [r]: { id: string }[] = await tx`
                  INSERT INTO reports (name, description, model_id, folder_id, definition, tags, created_by, updated_by)
                  VALUES (${name}, ${row.description}, ${src.model_id}, ${folderId}, ${JSON.stringify(parseJson(row.definition))}::jsonb, ${row.tags ?? []}::text[], ${a.id}, ${a.id})
                  RETURNING id`;
                await keepRevision(tx, (r as { id: string }).id, ctx.deps.config.reportRevisions);
                await copyImages(
                  tx,
                  id,
                  (r as { id: string }).id,
                  ReportDefinitionReadSchema.parse(parseJson(row.definition)),
                );
                await ctx.audit(tx, {
                  action: "report.duplicate",
                  target: { type: "report", id: (r as { id: string }).id, name },
                  details: {
                    from: row.name,
                    fromId: id,
                    folder: await folderName(tx, folderId),
                  },
                });
                return (r as { id: string }).id;
              });
              return json(await detail(sql, a, newId), { status: 201 });
            } catch (err) {
              if (pgCode(err) === "23503") throw errors.notFound("Model not found");
              if (pgCode(err) !== "23505") throw err;
            }
          }
          throw nameTaken();
        },
      ),
    },

    "/api/reports/:id/move": {
      POST: handler({ access: "editor", body: MoveReportRequestSchema }, async (ctx, body) => {
        const id = reportId(ctx.params);
        const { sql } = ctx.deps;
        const a = actor(ctx);
        await requireReport(sql, a, id, "edit", "You can't move this report");
        const folderId = body.folderId.toLowerCase();
        await requireFolder(
          sql,
          a,
          folderId,
          "edit",
          "You need edit on that folder to move reports into it",
        );
        try {
          await sql.begin(async (tx) => {
            const [r]: { name: string; folder_id: string }[] = await tx`
              SELECT name::text AS name, folder_id FROM reports WHERE id = ${id} FOR UPDATE`;
            if (!r) throw errors.notFound("Report not found");
            await holdFolder(tx, folderId);
            // Again under the locks, so a concurrent move or revoke that committed first wins.
            await requireReport(tx, a, id, "edit", "You can't move this report");
            await requireFolder(
              tx,
              a,
              folderId,
              "edit",
              "You need edit on that folder to move reports into it",
            );
            // The definition, revision, schedules and runs stay; who can reach them changes now.
            await tx`UPDATE reports SET folder_id = ${folderId} WHERE id = ${id}`;
            if (r.folder_id !== folderId)
              await ctx.audit(tx, {
                action: "report.move",
                target: { type: "report", id, name: r.name },
                details: {
                  changes: {
                    folder: {
                      from: await folderName(tx, r.folder_id),
                      to: await folderName(tx, folderId),
                    },
                  },
                },
              });
          });
        } catch (err) {
          if (pgCode(err) === "23505") throw nameTaken();
          throw err;
        }
        return detail(sql, a, id);
      }),
    },

    "/api/reports/:id/tags": {
      PUT: handler({ access: "editor", body: SetReportTagsRequestSchema }, async (ctx, body) => {
        const id = reportId(ctx.params);
        const { sql } = ctx.deps;
        const a = actor(ctx);
        await requireReport(sql, a, id, "edit", "You can't change this report's tags");
        await sql.begin((tx) => setTagsTx(tx, ctx, id, body.tags, body.expected));
        return detail(sql, a, id);
      }),
    },

    "/api/reports/:id/favourite": {
      PUT: handler({ access: "viewer" }, async (ctx) => {
        const id = reportId(ctx.params);
        const { sql } = ctx.deps;
        const a = actor(ctx);
        await requireReport(sql, a, id, "view");
        try {
          const added = await sql`INSERT INTO report_favourites (user_id, report_id)
            SELECT ${a.id}, id FROM reports WHERE id = ${id}
            ON CONFLICT DO NOTHING RETURNING report_id`;
          // Nothing added: already a favourite, or the report was deleted since the check.
          if (!added.length) {
            const [kept] = await sql`SELECT 1 FROM report_favourites
              WHERE user_id = ${a.id} AND report_id = ${id}`;
            if (!kept) throw errors.notFound("Report not found");
          }
        } catch (err) {
          // The report was deleted between the check and the insert.
          if (pgCode(err) === "23503") throw errors.notFound("Report not found");
          throw err;
        }
      }),
      DELETE: handler({ access: "viewer" }, async (ctx) => {
        const id = reportId(ctx.params);
        const { sql } = ctx.deps;
        const a = actor(ctx);
        await requireReport(sql, a, id, "view");
        await sql`DELETE FROM report_favourites WHERE user_id = ${a.id} AND report_id = ${id}`;
      }),
    },
  };
}
