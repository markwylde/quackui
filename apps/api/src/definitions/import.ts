/**
 * Previewing and applying a definitions bundle (models-reports-as-code D4–D8). Preview runs the
 * same saves as an import, each in a savepoint so every problem is found, then rolls back.
 */
import {
  applyFolderMap,
  assignSourceKeys,
  canonicalJson,
  compareFolderPaths,
  compareNames,
  imagesOf,
  importReportDefinition,
  normaliseDefinition,
  normaliseDescription,
  reportKey,
  sameCanonical,
  sourceKeyName,
} from "@quackui/report/definitions";
import {
  type DefinitionsBundle,
  DefinitionsBundleSchema,
  FOLDER_MAX_DEPTH,
  type FolderPath,
  folderPathKey,
  folderPathLabel,
  type ImportPlan,
  type ImportResult,
  MAX_BUNDLE_BYTES,
  type ModelDefinition,
  ModelDefinitionSchema,
  type ModelSourceBinding,
  type PlanItem,
  type PlanSource,
  type PreviewImportRequest,
  type Problem,
  type ReportDefinition,
  ReportDefinitionReadSchema,
  ReportDefinitionSchema,
  type SourceKind,
  WRITE_FEATURES,
} from "@quackui/shared";
import type { SQL, TransactionSQL } from "bun";
import { lockRowSecurity } from "../access/rowsecurity.ts";
import { LOCKS } from "../db.ts";
import { type Ctx, errors, HttpError } from "../http.ts";
import { createModelTx, updateModelTx } from "../models/routes.ts";
import {
  actor,
  checkAgainstModel,
  createReportTx,
  setTagsTx,
  updateReportTx,
} from "../reports/routes.ts";
import { parseJson } from "../sources/repo.ts";
import { type FolderTree, loadFolderTree } from "./folders.ts";

/** Parses bundle text: 400 with where it is wrong. */
export function parseBundle(text: string): DefinitionsBundle {
  if (Buffer.byteLength(text) > MAX_BUNDLE_BYTES)
    throw errors.badRequest(`A bundle can be at most ${MAX_BUNDLE_BYTES / 1024 / 1024} MB`);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new HttpError(400, "invalid_bundle", `The bundle isn't JSON: ${(err as Error).message}`);
  }
  const format = (raw as { format?: unknown } | null)?.format;
  if (format !== "quackui.definitions/v1")
    throw new HttpError(
      400,
      "invalid_bundle",
      `This isn't a QuackUI definitions bundle (format ${JSON.stringify(format ?? null)})`,
    );
  const parsed = DefinitionsBundleSchema.safeParse(raw);
  if (!parsed.success)
    throw new HttpError(
      400,
      "invalid_bundle",
      parsed.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join(".") || "bundle"}: ${i.message}`)
        .join("; "),
      { issues: parsed.error.issues.slice(0, 50) },
    );
  return parsed.data;
}

type SourceRow = {
  id: string;
  location: SourceKind;
  relative_path: string;
  name: string;
  status: string;
  fingerprint: string | null;
};
type TargetModel = { id: string; name: string; description: string | null; version: number };
type TargetReport = {
  id: string;
  name: string;
  description: string | null;
  model_id: string;
  model_name: string;
  folder_id: string;
  definition: unknown;
  tags: string[] | null;
  revision: number;
};

type ModelWork = {
  item: PlanItem;
  bundled: DefinitionsBundle["models"][number];
  target: TargetModel | undefined;
  bindings: ModelSourceBinding[];
  /** Set once saved, or the target's when unchanged. */
  id: string | null;
};
type ReportWork = {
  item: PlanItem;
  target: TargetReport | undefined;
  id: string;
  folder: FolderPath;
  bundledModel: ModelWork | undefined;
  targetModelId: string | undefined;
  definition: ReportDefinition | null;
  tags: string[];
  description: string | null;
  defChanged: boolean;
  tagsChanged: boolean;
};

const ROW_SECURITY_CODES = new Set(["row_rule_conflict", "row_security_overlap"]);

/** What an error from a save means for the plan: the item's problems. Other errors propagate. */
function problemsFrom(err: unknown): Problem[] {
  const pg = err as { errno?: string; code?: string };
  if (pg?.errno === "23505" || pg?.code === "23505")
    return [{ code: "name_taken", message: "The name is already taken there" }];
  if (!(err instanceof HttpError) || err.status >= 500) throw err;
  const listed = (err.details as { problems?: unknown } | undefined)?.problems;
  if (ROW_SECURITY_CODES.has(err.code))
    return [{ code: err.code, message: `Make this change in QuackUI first: ${err.message}` }];
  if (Array.isArray(listed) && listed.length)
    return listed.map(
      (p: { code?: string; message?: string; itemId?: string; blockId?: string }) => ({
        code: p.code ?? err.code,
        message: p.message ?? err.message,
        ...((p.itemId ?? p.blockId) ? { itemId: p.itemId ?? p.blockId } : {}),
      }),
    );
  return [{ code: err.code, message: err.message }];
}

const sha256 = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

class Rollback extends Error {}

export type ImportOutcome = { plan: ImportPlan; result?: ImportResult };

/**
 * Plans the bundle against this environment and runs it. `preview` rolls everything back;
 * `apply` commits when the plan matches `planId` and has no problems.
 */
export async function runImport(
  ctx: Ctx,
  request: PreviewImportRequest & { planId?: string },
  mode: "preview" | "apply",
): Promise<ImportOutcome> {
  const bundle = parseBundle(request.bundle);
  // Every entry this import writes says so.
  const ictx: Ctx = {
    ...ctx,
    audit: (tx, entry) =>
      ctx.audit(tx, { ...entry, details: { ...entry.details, imported: true } }),
  };
  let outcome: ImportOutcome | undefined;
  try {
    await ctx.deps.sql.begin(async (tx) => {
      // Advisory locks before row locks, as the routes take them (D5).
      await tx`SELECT pg_advisory_xact_lock(${LOCKS.folders})`;
      await lockRowSecurity(tx);
      const run = await execute(tx, ictx, bundle, request);
      outcome = { plan: run.plan };
      if (mode === "preview") throw new Rollback();
      if (request.planId !== run.plan.planId) throw planChanged();
      if (run.plan.hasProblems)
        throw new HttpError(400, "import_problems", "The import has problems; fix them first", {
          problems: run.plan.problems,
        });
      outcome.result = run.result;
      const { created, updated, foldersCreated } = run.result.counts;
      if (created + updated + foldersCreated > 0)
        await ctx.audit(tx, {
          action: "definitions.import",
          details: { ...run.result.counts },
        });
    });
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
  return outcome as ImportOutcome;
}

/**
 * A drill-through to a report no bundle can name (in someone's My reports, or gone) is left out of
 * every export, so its absence from the bundle says nothing: the stored one is kept, by block id.
 */
function keepUnnamedDrillThroughs(def: unknown, stored: unknown, sharedIds: Set<string>) {
  type Block = { id?: unknown; drillThrough?: { report?: unknown } };
  const blocksOf = (d: unknown): Block[] => {
    const b = (d as { blocks?: unknown } | null)?.blocks;
    return Array.isArray(b) ? (b as Block[]) : [];
  };
  const before = new Map(blocksOf(stored).map((b) => [b.id, b]));
  for (const block of blocksOf(def)) {
    if (block.drillThrough) continue;
    const kept = before.get(block.id)?.drillThrough;
    if (kept && typeof kept.report === "string" && !sharedIds.has(kept.report))
      block.drillThrough = kept;
  }
}

/** Source key → source id, as `exportDefinitions` would key the models here (D2). */
async function keysAsExported(tx: SQL, sources: SourceRow[]): Promise<Map<string, string>> {
  const rows: { model: string; alias: string; source_id: string }[] = await tx`
    SELECT m.name::text AS model, v.alias, v.source_id FROM models m
    JOIN model_version_sources v ON v.model_id = m.id AND v.version = m.current_version`;
  rows.sort((a, b) => compareNames(a.model, b.model) || compareNames(a.alias, b.alias));
  const byId = new Map(sources.map((x) => [x.id, x]));
  const keys = assignSourceKeys(
    rows.flatMap((r) => {
      const x = byId.get(r.source_id);
      return x
        ? [{ id: x.id, kind: x.location, path: sourceKeyName(x.location, x.relative_path, x.name) }]
        : [];
    }),
  );
  return new Map([...keys].map(([id, key]) => [key, id]));
}

const planChanged = () =>
  new HttpError(
    409,
    "plan_changed",
    "Something changed since the preview; preview the import again",
  );

async function execute(
  tx: TransactionSQL,
  ctx: Ctx,
  bundle: DefinitionsBundle,
  request: PreviewImportRequest,
): Promise<{ plan: ImportPlan; result: ImportResult }> {
  const problems: Problem[] = [];
  const folderMap = request.folderMap ?? [];
  const sourceMap = request.sourceMap ?? {};

  // Sources: the map, then the same kind and name (D2).
  const sourceRows: SourceRow[] = await tx`
    SELECT id, location::text AS location, relative_path, name, status::text AS status, fingerprint
    FROM sources`;
  const sourceById = new Map(sourceRows.map((s) => [s.id, s]));
  // Same-named sources are told apart by the keys an export here would give them (#2, #3…).
  const exportKeys = await keysAsExported(tx, sourceRows);
  const planSources: PlanSource[] = bundle.sources.map((s) => {
    const mapped = sourceMap[s.key]?.toLowerCase();
    let row: SourceRow | undefined;
    let matchedBy: PlanSource["matchedBy"] = null;
    if (mapped) {
      row = sourceById.get(mapped);
      matchedBy = "map";
      if (!row)
        problems.push({
          code: "unknown_source",
          message: `The source mapped to "${s.key}" doesn't exist`,
        });
    } else {
      const same = sourceRows.filter(
        (r) =>
          r.location === s.kind &&
          (s.kind === "postgres"
            ? r.name.toLowerCase() === s.path.toLowerCase()
            : sourceKeyName(r.location, r.relative_path, r.name) === s.path),
      );
      const keyed = same.length > 1 ? sourceById.get(exportKeys.get(s.key) ?? "") : undefined;
      if (same.length === 1 || keyed) {
        row = keyed ?? same[0];
        matchedBy = "default";
      } else
        problems.push({
          code: "unbound_source",
          message:
            same.length > 1
              ? `Several sources match "${s.key}"; map it to one`
              : `No source matches "${s.key}"; map it to one`,
        });
    }
    if (row && row.status !== "ready")
      problems.push({
        code: "source_not_ready",
        message: `"${s.key}" is bound to ${row.name}, which is ${row.status}; it must be ready`,
      });
    return {
      key: s.key,
      kind: s.kind,
      path: s.path,
      sourceId: row?.id ?? null,
      sourceName: row?.name ?? null,
      matchedBy: row ? matchedBy : null,
    };
  });
  const boundId = new Map(planSources.map((s) => [s.key, s.sourceId]));

  // Models, matched by name ignoring case.
  const targetModels: TargetModel[] = await tx`
    SELECT id, name::text AS name, description, current_version AS version FROM models`;
  const targetModelByName = new Map(targetModels.map((m) => [m.name.toLowerCase(), m]));
  const currentDefs: { model_id: string; definition: unknown }[] = await tx`
    SELECT mv.model_id, mv.definition FROM models m
    JOIN model_versions mv ON mv.model_id = m.id AND mv.version = m.current_version`;
  const currentBindings: { model_id: string; alias: string; source_id: string }[] = await tx`
    SELECT v.model_id, v.alias, v.source_id FROM models m
    JOIN model_version_sources v ON v.model_id = m.id AND v.version = m.current_version`;
  const defOf = new Map(currentDefs.map((d) => [d.model_id, parseJson(d.definition)]));

  const bundledNames = new Map<string, number>();
  for (const m of bundle.models)
    bundledNames.set(m.name.toLowerCase(), (bundledNames.get(m.name.toLowerCase()) ?? 0) + 1);
  const models: ModelWork[] = bundle.models.map((m) => {
    const target = targetModelByName.get(m.name.toLowerCase());
    const item: PlanItem = {
      kind: "model",
      name: m.name,
      action: target ? "update" : "create",
      targetId: target?.id ?? null,
      problems: [],
      warnings: [],
    };
    if ((bundledNames.get(m.name.toLowerCase()) ?? 0) > 1)
      item.problems.push({ code: "duplicate_model", message: `The bundle has "${m.name}" twice` });
    const bindings: ModelSourceBinding[] = [];
    for (const b of m.sources) {
      const id = boundId.get(b.source);
      if (id) bindings.push({ alias: b.alias, sourceId: id });
      else
        item.problems.push({
          code: "unbound_source",
          message: `Source "${b.source}" for "${b.alias}" isn't bound`,
        });
    }
    if (!target) item.warnings.push("Only admins can use this model until groups are given access");
    if (target && !item.problems.length) {
      const stored = currentBindings
        .filter((x) => x.model_id === target.id)
        .map((x) => ({ alias: x.alias, sourceId: x.source_id }))
        .sort((a, b) => (a.alias < b.alias ? -1 : 1));
      const mine = [...bindings].sort((a, b) => (a.alias < b.alias ? -1 : 1));
      const storedDef = ModelDefinitionSchema.safeParse(defOf.get(target.id));
      if (
        target.name === m.name &&
        normaliseDescription(target.description) === normaliseDescription(m.description) &&
        sameCanonical(stored, mine) &&
        storedDef.success &&
        sameCanonical(normaliseDefinition(storedDef.data), normaliseDefinition(m.definition))
      )
        item.action = "unchanged";
    }
    return { item, bundled: m, target, bindings, id: target?.id ?? null };
  });
  const bundledModelByName = new Map(models.map((m) => [m.bundled.name.toLowerCase(), m]));

  // Folders after mapping, and those to create.
  const folders: FolderTree = await loadFolderTree(tx);
  const toCreate = new Map<string, FolderPath>();
  const mappedOf = (folder: FolderPath) => applyFolderMap(folder, folderMap);

  // Reports, matched by mapped folder, model and name ignoring case.
  const targetReports: TargetReport[] = await tx`
    SELECT r.id, r.name::text AS name, r.description, r.model_id, m.name::text AS model_name,
           r.folder_id, r.definition, r.tags, r.revision
    FROM reports r JOIN models m ON m.id = r.model_id`;
  const targetReportByKey = new Map<string, TargetReport>();
  for (const r of targetReports) {
    const path = folders.pathOf(r.folder_id);
    if (path) targetReportByKey.set(reportKey(path, r.model_name, r.name), r);
  }
  const reportWork: ReportWork[] = [];
  const bundledReportByKey = new Map<string, ReportWork[]>();
  for (const r of bundle.reports) {
    const folder = mappedOf(r.folder);
    const key = reportKey(folder, r.model, r.name);
    const target = targetReportByKey.get(key);
    const bundledModel = bundledModelByName.get(r.model.toLowerCase());
    const targetModel = targetModelByName.get(r.model.toLowerCase());
    const item: PlanItem = {
      kind: "report",
      name: r.name,
      model: r.model,
      folder,
      action: target ? "update" : "create",
      targetId: target?.id ?? null,
      problems: [],
      warnings: [],
    };
    if (!bundledModel && !targetModel)
      item.problems.push({
        code: "unknown_model",
        message: `Model "${r.model}" is neither in the bundle nor here`,
      });
    if (folder.length > FOLDER_MAX_DEPTH)
      item.problems.push({
        code: "folder_too_deep",
        message: `${folderPathLabel(folder)} is more than ${FOLDER_MAX_DEPTH} folders deep`,
      });
    else
      for (let n = 1; n <= folder.length; n++) {
        const prefix = folder.slice(0, n);
        if (!folders.idOf(prefix)) toCreate.set(folderPathKey(prefix), prefix);
      }
    const work: ReportWork = {
      item,
      target,
      id: target?.id ?? crypto.randomUUID(),
      folder,
      bundledModel,
      targetModelId: targetModel?.id,
      definition: null,
      tags: r.tags,
      description: normaliseDescription(r.description),
      defChanged: !target,
      tagsChanged: !target && r.tags.length > 0,
    };
    reportWork.push(work);
    bundledReportByKey.set(key, [...(bundledReportByKey.get(key) ?? []), work]);
  }
  for (const list of bundledReportByKey.values())
    if (list.length > 1) {
      const first = list[0] as ReportWork;
      problems.push({
        code: "duplicate_report",
        message: `${list.length} reports would be "${first.item.name}" on ${first.item.model} in ${folderPathLabel(first.folder)}`,
      });
      for (const w of list)
        w.item.problems.push({
          code: "duplicate_report",
          message: "Another report in the bundle lands in the same place",
        });
    }

  // Definitions with references resolved (D3), and what changed (D7).
  const referencedReports = new Set<string>();
  const sharedIds = new Set([...targetReportByKey.values()].map((r) => r.id));
  for (const [i, r] of bundle.reports.entries()) {
    const work = reportWork[i] as ReportWork;
    const imported = importReportDefinition(
      r.definition,
      (ref) => {
        const key = reportKey(mappedOf(ref.folder), ref.model, ref.name);
        const bundled = bundledReportByKey.get(key)?.[0]?.id;
        if (bundled) return bundled;
        const target = targetReportByKey.get(key)?.id;
        if (target) referencedReports.add(target);
        return target ?? null;
      },
      imagesOf(parseJson(work.target?.definition)),
    );
    for (const u of imported.unresolved)
      work.item.problems.push({
        code: "unknown_drill_through",
        message: `Drill-through to "${u.ref.name}" on ${u.ref.model} in ${folderPathLabel(mappedOf(u.ref.folder))} finds no report`,
        itemId: u.blockId,
      });
    for (const id of imported.emptyImages)
      work.item.warnings.push(`Image block ${id} is empty; upload its picture after importing`);
    if (work.target)
      keepUnnamedDrillThroughs(imported.definition, parseJson(work.target.definition), sharedIds);
    const parsed = ReportDefinitionSchema.safeParse(imported.definition);
    if (!parsed.success) {
      for (const issue of parsed.error.issues.slice(0, 10))
        work.item.problems.push({
          code: "invalid_report",
          message: `${issue.path.join(".")}: ${issue.message}`,
        });
      continue;
    }
    work.definition = parsed.data;
    const t = work.target;
    if (t) {
      const stored = ReportDefinitionReadSchema.safeParse(parseJson(t.definition));
      work.defChanged = !(
        t.name === r.name &&
        normaliseDescription(t.description) === work.description &&
        stored.success &&
        sameCanonical(normaliseDefinition(stored.data), normaliseDefinition(parsed.data))
      );
      work.tagsChanged = !Bun.deepEquals(t.tags ?? [], r.tags);
      if (!work.defChanged && !work.tagsChanged) work.item.action = "unchanged";
    }
  }

  // Target state the plan rests on: versions, revisions, tags and source fingerprints (D8).
  const basis = {
    bundle: sha256(request.bundle),
    sourceMap: Object.entries(sourceMap).sort(([a], [b]) => (a < b ? -1 : 1)),
    folderMap,
    models: models.map((m) => m.target && { id: m.target.id, version: m.target.version }),
    reports: reportWork.map(
      (r) => r.target && { id: r.target.id, revision: r.target.revision, tags: r.target.tags },
    ),
    referenced: targetModels
      .filter((m) => reportWork.some((r) => !r.bundledModel && r.targetModelId === m.id))
      .map((m) => ({ id: m.id, version: m.version }))
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
    drillTargets: [...referencedReports].sort(),
    sources: planSources.map((s) => {
      const row = s.sourceId ? sourceById.get(s.sourceId) : undefined;
      return row && { id: row.id, status: row.status, fingerprint: row.fingerprint };
    }),
  };

  // Hold what the plan rests on until commit, in the routes' order: reports, then models, then
  // sources (D5). Anything that moved since it was read makes the plan stale.
  const lockedReports = [
    ...new Set([
      ...reportWork.flatMap((r) => (r.target ? [r.target.id] : [])),
      ...referencedReports,
    ]),
  ].sort();
  const lockedModels = [
    ...new Set([
      ...models.flatMap((m) => (m.target ? [m.target.id] : [])),
      ...basis.referenced.map((m) => m.id),
    ]),
  ].sort();
  const lockedSources = [
    ...new Set(planSources.flatMap((x) => (x.sourceId ? [x.sourceId] : []))),
  ].sort();
  const nowReports: { id: string; revision: number; tags: string[] | null }[] = lockedReports.length
    ? await tx`SELECT id, revision, tags FROM reports WHERE id IN ${tx(lockedReports)}
        ORDER BY id FOR UPDATE`
    : [];
  const nowModels: { id: string; version: number }[] = lockedModels.length
    ? await tx`SELECT id, current_version AS version FROM models WHERE id IN ${tx(lockedModels)}
        ORDER BY id FOR UPDATE`
    : [];
  const nowSources: { id: string; status: string; fingerprint: string | null }[] =
    lockedSources.length
      ? await tx`SELECT id, status::text AS status, fingerprint FROM sources
          WHERE id IN ${tx(lockedSources)} ORDER BY id FOR SHARE`
      : [];
  const readReports = new Map(targetReports.map((r) => [r.id, r]));
  const readModels = new Map(targetModels.map((m) => [m.id, m]));
  const moved =
    nowReports.length !== lockedReports.length ||
    nowModels.length !== lockedModels.length ||
    nowSources.length !== lockedSources.length ||
    nowReports.some((r) => {
      const was = readReports.get(r.id);
      return was?.revision !== r.revision || !Bun.deepEquals(was.tags ?? [], r.tags ?? []);
    }) ||
    nowModels.some((m) => readModels.get(m.id)?.version !== m.version) ||
    nowSources.some((x) => {
      const was = sourceById.get(x.id);
      return was?.status !== x.status || was.fingerprint !== x.fingerprint;
    });
  if (moved) throw planChanged();

  // Run it: folders, then models, then reports.
  const folderList = [...toCreate.values()].sort(compareFolderPaths);
  for (const path of folderList) {
    const parentId = path.length > 1 ? (folders.idOf(path.slice(0, -1)) ?? null) : null;
    const name = path[path.length - 1] as string;
    const [f]: { id: string }[] = await tx`
      INSERT INTO folders (parent_id, root_owner_id, name, created_by)
      VALUES (${parentId}, NULL, ${name}, ${ctx.user?.id ?? null}) RETURNING id`;
    const id = (f as { id: string }).id;
    folders.add(id, path);
    await ctx.audit(tx, {
      action: "folder.create",
      target: { type: "folder", id, name },
      details: { parent: path.length > 1 ? (path[path.length - 2] as string) : null },
    });
  }

  const step = async (item: PlanItem, fn: (q: SQL) => Promise<void>) => {
    try {
      await tx.savepoint(fn);
    } catch (err) {
      item.problems.push(...problemsFrom(err));
    }
  };
  const features = [...WRITE_FEATURES];
  for (const m of models) {
    if (m.item.problems.length || m.item.action === "unchanged") continue;
    const body = {
      name: m.bundled.name,
      description: normaliseDescription(m.bundled.description) ?? undefined,
      sources: m.bindings,
      definition: m.bundled.definition as ModelDefinition,
      writeFeatures: features,
    };
    await step(m.item, async (q) => {
      if (m.target)
        await updateModelTx(q, ctx, m.target.id, { ...body, expectedVersion: m.target.version });
      else m.id = await createModelTx(q, ctx, body);
    });
  }

  for (const r of reportWork) {
    // Checked even with problems found so far, so every problem shows (spec: item by item).
    if (!r.definition) continue;
    if (r.bundledModel?.item.problems.length) {
      r.item.problems.push({ code: "model_problems", message: "Its model has problems" });
      continue;
    }
    // A duplicate would only fail against its twin; its problem is already shown.
    if (r.item.problems.some((p) => p.code === "duplicate_report")) continue;
    const modelId = r.bundledModel?.id ?? r.targetModelId;
    const folderId = folders.idOf(r.folder);
    if (!modelId || !folderId) continue;
    const definition = r.definition;
    // A report kept as it is must still fit its model when the bundle changes that model.
    const modelChanged = r.bundledModel !== undefined && r.bundledModel.item.action !== "unchanged";
    if (r.target && !r.defChanged && !modelChanged && !r.tagsChanged) continue;
    await step(r.item, async (q) => {
      if (r.target && !r.defChanged && modelChanged) {
        const previous = parseJson(r.target.definition) as
          | Pick<ReportDefinition, "calculations">
          | undefined;
        await checkAgainstModel(q, modelId, definition, r.id, previous ?? undefined, actor(ctx));
      }
      if (r.target) {
        if (r.defChanged)
          await updateReportTx(q, ctx, r.id, {
            name: r.item.name,
            description: r.description,
            definition,
            revision: r.target.revision,
            writeFeatures: features,
            keepCharts: true,
          });
      } else
        await createReportTx(q, ctx, {
          id: r.id,
          name: r.item.name,
          description: r.description,
          modelId,
          folderId,
          definition,
        });
      if (r.tagsChanged) await setTagsTx(q, ctx, r.id, r.tags, r.target?.tags ?? []);
    });
  }

  const items = [...models.map((m) => m.item), ...reportWork.map((r) => r.item)];
  const hasProblems = problems.length > 0 || items.some((i) => i.problems.length > 0);
  const planBody = {
    sources: planSources,
    folders: [...folderList.map((path) => ({ path, exists: false }))],
    items,
    problems,
    hasProblems,
  };
  const plan: ImportPlan = { planId: sha256(canonicalJson({ basis, planBody })), ...planBody };
  const ids = [...models.map((m) => m.id), ...reportWork.map((r) => r.id)];
  const result: ImportResult = {
    items: items.map((i, n) => ({
      kind: i.kind,
      name: i.name,
      action: i.action,
      id: ids[n] ?? "",
    })),
    counts: {
      created: items.filter((i) => i.action === "create").length,
      updated: items.filter((i) => i.action === "update").length,
      unchanged: items.filter((i) => i.action === "unchanged").length,
      foldersCreated: folderList.length,
    },
  };
  return { plan, result };
}
