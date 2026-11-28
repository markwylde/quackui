import { fieldIndex, validateReport } from "@quackui/report";
import { validateChartOptionPaths } from "@quackui/report/chart-option-paths";
import { validateChartOptionsForWrite } from "@quackui/report/chart-option-write";
import {
  CHART_TEMPLATES,
  CHART_TYPES,
  CHART_WRITE_VERSION,
  CreateReportRequestSchema,
  defaultChartConfig,
  defaultDefinition,
  type ModelDefinition,
  type ReportDefinition,
  ReportDefinitionReadSchema,
  type ReportDetail,
  type ReportSummary,
  UpdateReportRequestSchema,
  unsupportedChart,
  WRITE_FEATURES,
  writeFeaturesUsed,
} from "@quackui/shared";
import type { SQL } from "bun";
import { errors, type Handler, HttpError, json } from "../http.ts";
import { parseJson, UUID_RE } from "../sources/repo.ts";

type ReportRow = {
  id: string;
  name: string;
  description: string | null;
  model_id: string;
  model_name: string;
  model_version: number;
  definition: unknown;
  revision: number;
  created_by: string | null;
  created_by_name: string | null;
  created_at: Date;
  updated_by: string | null;
  updated_by_name: string | null;
  updated_at: Date;
};

const pgCode = (err: unknown) => {
  const e = err as { errno?: string; code?: string };
  return e?.errno ?? e?.code;
};

const nameTaken = () => new HttpError(409, "name_taken", "A report with that name already exists");

function reportId(params: Record<string, string>): string {
  const id = params.id ?? "";
  if (!UUID_RE.test(id)) throw errors.notFound("Report not found");
  return id.toLowerCase();
}

const person = (id: string | null, name: string | null) =>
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

/**
 * Refuses a save when the stored or submitted definition uses a report feature the client
 * didn't declare it can round-trip (design D6). `previous` is the stored raw JSON.
 */
function checkWriteFeatures(
  declared: string[] | undefined,
  submitted: unknown,
  previous?: unknown,
) {
  const known = new Set<string>(WRITE_FEATURES);
  const have = new Set(declared ?? []);
  const used = new Set([...writeFeaturesUsed(submitted), ...writeFeaturesUsed(previous)]);
  const missing = [...used].filter((f) => known.has(f) && !have.has(f)).sort();
  if (missing.length)
    throw new HttpError(
      409,
      "unsupported_write_features",
      "Reload or upgrade the editor: this report uses features it can't save",
      { missing },
    );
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
    blockCount: def?.blocks?.length ?? 0,
    revision: row.revision,
    createdBy: person(row.created_by, row.created_by_name),
    createdAt: row.created_at.toISOString(),
    updatedBy: person(row.updated_by, row.updated_by_name),
    updatedAt: row.updated_at.toISOString(),
  };
}

const SELECT = (sql: SQL) => sql`
  SELECT r.*, m.name AS model_name, m.current_version AS model_version,
         cu.display_name AS created_by_name, uu.display_name AS updated_by_name
  FROM reports r JOIN models m ON m.id = r.model_id
  LEFT JOIN users cu ON cu.id = r.created_by LEFT JOIN users uu ON uu.id = r.updated_by`;

async function detail(sql: SQL, id: string): Promise<{ report: ReportDetail }> {
  const [row]: ReportRow[] = await sql`${SELECT(sql)} WHERE r.id = ${id}`;
  if (!row) throw errors.notFound("Report not found");
  return {
    report: { ...summary(row), definition: definitionOf(row), modelVersion: row.model_version },
  };
}

/**
 * Lock the model row (FOR SHARE, so model saves and deletes wait for us) and validate the
 * definition against its current version.
 */
async function checkAgainstModel(tx: SQL, modelId: string, def: ReportDefinition) {
  const [m]: { current_version: number }[] = await tx`
    SELECT current_version FROM models WHERE id = ${modelId} FOR SHARE`;
  if (!m) throw errors.notFound("Model not found");
  const [v]: { definition: unknown }[] = await tx`
    SELECT definition FROM model_versions WHERE model_id = ${modelId} AND version = ${m.current_version}`;
  const model = parseJson<ModelDefinition>(v?.definition);
  if (!model) throw new Error(`model ${modelId} has no current version`);
  const problems = validateReport(def, model);
  const fields = fieldIndex(model);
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
  if (problems.length)
    throw new HttpError(400, "invalid_report", "The report doesn't fit its model", { problems });
}

export function reportRoutes(handler: Handler) {
  return {
    "/api/reports": {
      GET: handler({ access: "viewer" }, async (ctx) => {
        const { sql } = ctx.deps;
        const rows: ReportRow[] = await sql`${SELECT(sql)} ORDER BY r.updated_at DESC, r.name`;
        return { reports: rows.map(summary) };
      }),
      POST: handler({ access: "editor", body: CreateReportRequestSchema }, async (ctx, body) => {
        const { sql } = ctx.deps;
        const modelId = body.modelId.toLowerCase();
        const submitted = body.definition ?? defaultDefinition();
        checkChartWriteVersion(body.chartWriteVersion, submitted);
        checkWriteFeatures(body.writeFeatures, submitted);
        const def = withChartDefaults(submitted, body.chartWriteVersion);
        const user = ctx.user?.id ?? null;
        try {
          const id = await sql.begin(async (tx) => {
            await checkAgainstModel(tx, modelId, def);
            const [r]: { id: string }[] = await tx`
              INSERT INTO reports (name, description, model_id, definition, created_by, updated_by)
              VALUES (${body.name}, ${body.description ?? null}, ${modelId}, ${JSON.stringify(def)}::jsonb, ${user}, ${user})
              RETURNING id`;
            return (r as { id: string }).id;
          });
          return json(await detail(sql, id), { status: 201 });
        } catch (err) {
          if (pgCode(err) === "23505") throw nameTaken();
          if (pgCode(err) === "23503") throw errors.notFound("Model not found");
          throw err;
        }
      }),
    },

    "/api/reports/:id": {
      GET: handler({ access: "viewer" }, async (ctx) => detail(ctx.deps.sql, reportId(ctx.params))),
      PUT: handler({ access: "editor", body: UpdateReportRequestSchema }, async (ctx, body) => {
        const id = reportId(ctx.params);
        const { sql } = ctx.deps;
        try {
          await sql.begin(async (tx) => {
            const [r]: { model_id: string; revision: number; definition: unknown }[] = await tx`
              SELECT model_id, revision, definition FROM reports WHERE id = ${id} FOR UPDATE`;
            if (!r) throw errors.notFound("Report not found");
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
            checkChartWriteVersion(body.chartWriteVersion, body.definition, previous);
            const definition = withChartDefaults(body.definition, body.chartWriteVersion, previous);
            await checkAgainstModel(tx, r.model_id, definition);
            await tx`
              UPDATE reports SET name = ${body.name}, description = ${body.description ?? null},
                definition = ${JSON.stringify(definition)}::jsonb, revision = revision + 1,
                updated_by = ${ctx.user?.id ?? null}, updated_at = now()
              WHERE id = ${id}`;
          });
        } catch (err) {
          if (pgCode(err) === "23505") throw nameTaken();
          throw err;
        }
        return detail(sql, id);
      }),
      DELETE: handler({ access: "editor" }, async (ctx) => {
        const id = reportId(ctx.params);
        const { sql, runs, schedules } = ctx.deps;
        const gone = await sql.begin(async (tx) => {
          const scheduleIds: { id: string }[] = await tx`
            SELECT id FROM report_schedules WHERE report_id = ${id}`;
          const runIds: { id: string }[] = await tx`
            SELECT id FROM report_runs WHERE report_id = ${id} AND status IN ('queued', 'running')`;
          const rows = await tx`DELETE FROM reports WHERE id = ${id} RETURNING id`;
          if (!rows.length) throw errors.notFound("Report not found");
          return { schedules: scheduleIds.map((r) => r.id), runs: runIds.map((r) => r.id) };
        });
        // After commit: stop the runs here and drop the cron entries (reconcile repairs failures).
        runs.abortRuns(gone.runs);
        await schedules.unregister(gone.schedules);
      }),
    },

    "/api/reports/:id/duplicate": {
      POST: handler({ access: "editor" }, async (ctx) => {
        const id = reportId(ctx.params);
        const { sql } = ctx.deps;
        const [src]: ReportRow[] = await sql`${SELECT(sql)} WHERE r.id = ${id}`;
        if (!src) throw errors.notFound("Report not found");
        const base = `${src.name} (copy`;
        const taken = new Set(
          (
            await sql`SELECT lower(name::text) AS n FROM reports WHERE lower(name::text) LIKE ${`${base.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`}`
          ).map((r: { n: string }) => r.n),
        );
        const user = ctx.user?.id ?? null;
        for (let n = 1, tries = 0; tries < 5; n++) {
          const name = n === 1 ? `${base})` : `${base} ${n})`;
          if (taken.has(name.toLowerCase())) continue;
          tries++;
          try {
            const [r]: { id: string }[] = await sql`
              INSERT INTO reports (name, description, model_id, definition, created_by, updated_by)
              VALUES (${name}, ${src.description}, ${src.model_id}, ${JSON.stringify(parseJson(src.definition))}::jsonb, ${user}, ${user})
              RETURNING id`;
            return json(await detail(sql, (r as { id: string }).id), { status: 201 });
          } catch (err) {
            if (pgCode(err) === "23503") throw errors.notFound("Model not found");
            if (pgCode(err) !== "23505") throw err;
          }
        }
        throw nameTaken();
      }),
    },
  };
}
