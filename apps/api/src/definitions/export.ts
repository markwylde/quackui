/** Exporting models and shared reports as a definitions bundle (models-reports-as-code D1–D3). */
import {
  assignSourceKeys,
  canonicalJson,
  compareFolderPaths,
  compareNames,
  exportReportDefinition,
  normaliseDefinition,
  normaliseDescription,
  sourceKeyName,
} from "@quackui/report/definitions";
import {
  type BundleModel,
  type BundleReport,
  type BundleSource,
  DEFINITIONS_FORMAT,
  type DefinitionsBundle,
  type ExportDefinitionsRequest,
  MAX_BUNDLE_BYTES,
  MAX_BUNDLE_MODELS,
  MAX_BUNDLE_REPORTS,
  ReportDefinitionReadSchema,
  type ReportRef,
  type SourceKind,
  unsupportedChart,
} from "@quackui/shared";
import type { SQL } from "bun";
import { errors, HttpError } from "../http.ts";
import { parseJson } from "../sources/repo.ts";
import { loadFolderTree } from "./folders.ts";

type ModelRow = {
  id: string;
  name: string;
  description: string | null;
  definition: unknown;
};
type BindingRow = {
  model_id: string;
  alias: string;
  source_id: string;
  location: SourceKind;
  relative_path: string;
  name: string;
};
type ReportRow = {
  id: string;
  name: string;
  description: string | null;
  model_id: string;
  model_name: string;
  folder_id: string;
  definition: unknown;
  tags: string[] | null;
};

const lower = (ids: readonly string[]) => [...new Set(ids.map((id) => id.toLowerCase()))];

/** The bundle for a selection, as canonical text, with its counts. */
export async function exportDefinitions(
  q: SQL,
  request: ExportDefinitionsRequest,
): Promise<{ text: string; models: number; reports: number }> {
  const folders = await loadFolderTree(q);
  const all = "all" in request;
  const reportIds = all ? [] : lower(request.reports ?? []);
  const modelIds = all ? [] : lower(request.models ?? []);

  // Every report, lightly, to name drill-through targets; the chosen ones in full.
  const names: { id: string; name: string; folder_id: string; model_name: string }[] = await q`
    SELECT r.id, r.name::text AS name, r.folder_id, m.name::text AS model_name
    FROM reports r JOIN models m ON m.id = r.model_id`;
  const refs = new Map<string, ReportRef>();
  for (const r of names) {
    const folder = folders.pathOf(r.folder_id);
    if (folder) refs.set(r.id, { folder, model: r.model_name, name: r.name });
  }

  let reports: ReportRow[] = [];
  if (all || reportIds.length) {
    reports = await q`
      SELECT r.id, r.name::text AS name, r.description, r.model_id, m.name::text AS model_name,
             r.folder_id, r.definition, r.tags
      FROM reports r JOIN models m ON m.id = r.model_id
      ${all ? q`` : q`WHERE r.id IN ${q(reportIds)}`}`;
    if (!all && reports.length !== reportIds.length) throw errors.notFound("Report not found");
    const priv = reports.filter((r) => !folders.pathOf(r.folder_id));
    if (all) reports = reports.filter((r) => folders.pathOf(r.folder_id));
    else if (priv.length)
      throw errors.badRequest(
        `"${priv[0]?.name}" is in someone's My reports; only reports in shared folders can be exported`,
      );
  }
  for (const r of reports) {
    const blocks = (parseJson<{ blocks?: unknown[] }>(r.definition)?.blocks ?? []) as unknown[];
    if (blocks.some(unsupportedChart))
      throw new HttpError(
        409,
        "unsupported_chart",
        `"${r.name}" has a chart this version can't read; upgrade QuackUI to export it`,
      );
  }

  const wanted = lower([...modelIds, ...reports.map((r) => r.model_id)]);
  const models: ModelRow[] = all
    ? await q`
        SELECT m.id, m.name::text AS name, m.description, mv.definition FROM models m
        JOIN model_versions mv ON mv.model_id = m.id AND mv.version = m.current_version`
    : wanted.length
      ? await q`
        SELECT m.id, m.name::text AS name, m.description, mv.definition FROM models m
        JOIN model_versions mv ON mv.model_id = m.id AND mv.version = m.current_version
        WHERE m.id IN ${q(wanted)}`
      : [];
  if (!all && models.length !== wanted.length) throw errors.notFound("Model not found");
  models.sort((a, b) => compareNames(a.name, b.name));

  const bindings: BindingRow[] = models.length
    ? await q`
        SELECT v.model_id, v.alias, s.id AS source_id, s.location::text AS location,
               s.relative_path, s.name
        FROM models m JOIN model_version_sources v ON v.model_id = m.id AND v.version = m.current_version
        JOIN sources s ON s.id = v.source_id
        WHERE m.id IN ${q(models.map((m) => m.id))}`
    : [];
  const bindingsOf = (id: string) =>
    bindings.filter((b) => b.model_id === id).sort((a, b) => compareNames(a.alias, b.alias));
  // Keys in the order sources are met: models by name, then their aliases.
  const ordered = models.flatMap((m) => bindingsOf(m.id));
  const keys = assignSourceKeys(
    ordered.map((b) => ({
      id: b.source_id,
      kind: b.location,
      path: sourceKeyName(b.location, b.relative_path, b.name),
    })),
  );
  const sources = new Map<string, BundleSource>();
  for (const b of ordered) {
    const key = keys.get(b.source_id) as string;
    sources.set(key, {
      key,
      kind: b.location,
      path: sourceKeyName(b.location, b.relative_path, b.name),
    });
  }

  const bundle: DefinitionsBundle = {
    format: DEFINITIONS_FORMAT,
    sources: [...sources.values()].sort((a, b) => compareNames(a.key, b.key)),
    models: models.map(
      (m): BundleModel => ({
        name: m.name,
        description: normaliseDescription(m.description),
        sources: bindingsOf(m.id).map((b) => ({
          alias: b.alias,
          source: keys.get(b.source_id) as string,
        })),
        definition: normaliseDefinition(parseJson(m.definition)) as BundleModel["definition"],
      }),
    ),
    reports: reports
      .map(
        (r): BundleReport => ({
          name: r.name,
          description: normaliseDescription(r.description),
          model: r.model_name,
          folder: folders.pathOf(r.folder_id) as string[],
          tags: r.tags ?? [],
          definition: normaliseDefinition(
            exportReportDefinition(
              ReportDefinitionReadSchema.parse(parseJson(r.definition)) as Record<string, unknown>,
              (id) => refs.get(id) ?? null,
            ),
          ),
        }),
      )
      .sort(
        (a, b) =>
          compareFolderPaths(a.folder, b.folder) ||
          compareNames(a.model, b.model) ||
          compareNames(a.name, b.name),
      ),
  };
  // Never hand out a file import would refuse.
  if (bundle.models.length > MAX_BUNDLE_MODELS)
    throw errors.badRequest(
      `A definitions file holds at most ${MAX_BUNDLE_MODELS} models; this would have ${bundle.models.length}. Choose fewer.`,
    );
  if (bundle.reports.length > MAX_BUNDLE_REPORTS)
    throw errors.badRequest(
      `A definitions file holds at most ${MAX_BUNDLE_REPORTS} reports; this would have ${bundle.reports.length}. Choose fewer.`,
    );
  const text = canonicalJson(bundle);
  if (Buffer.byteLength(text) > MAX_BUNDLE_BYTES)
    throw errors.badRequest(
      `A definitions file is at most ${MAX_BUNDLE_BYTES / 1024 / 1024} MB; this would be larger. Choose fewer.`,
    );
  return {
    text,
    models: bundle.models.length,
    reports: bundle.reports.length,
  };
}
