/** Models and reports as code (models-reports-as-code): the definitions bundle and its import. */
import { z } from "zod";
import { FOLDER_MAX_DEPTH } from "./access.ts";
import { AliasSchema, ModelDefinitionSchema, ProblemSchema } from "./models.ts";
import { ReportTagsSchema } from "./reports.ts";

export const DEFINITIONS_FORMAT = "quackui.definitions/v1";
export const DEFINITIONS_FILE_NAME = "quackui-definitions.json";
export const MAX_BUNDLE_MODELS = 200;
export const MAX_BUNDLE_REPORTS = 2000;
/** Bundle text, in UTF-8 bytes. */
export const MAX_BUNDLE_BYTES = 16 * 1024 * 1024;
/** Request body: the bundle travels as a JSON string, so escaping can roughly double it. */
export const MAX_IMPORT_REQUEST_BYTES = 40 * 1024 * 1024;
export const MAX_SOURCE_MAP = 200;
export const MAX_FOLDER_MAP = 100;

export const SOURCE_KINDS = ["data", "uploads", "postgres"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

const Name = z.string().trim().min(1).max(200);
const FolderName = z.string().trim().min(1).max(200);

/** Folder names from a shared top-level folder down. */
export const FolderPathSchema = z.array(FolderName).min(1).max(FOLDER_MAX_DEPTH);
export type FolderPath = z.infer<typeof FolderPathSchema>;

export const BundleSourceSchema = z.strictObject({
  key: z.string().min(1).max(600),
  kind: z.enum(SOURCE_KINDS),
  path: z.string().min(1).max(500),
});
export type BundleSource = z.infer<typeof BundleSourceSchema>;

export const BundleModelSchema = z.strictObject({
  name: Name,
  description: z.string().max(2000).nullable(),
  sources: z
    .array(z.strictObject({ alias: AliasSchema, source: z.string().min(1).max(600) }))
    .min(1)
    .max(20),
  definition: ModelDefinitionSchema,
});
export type BundleModel = z.infer<typeof BundleModelSchema>;

/** A report named by where it lives: a drill-through target in a bundle. */
export const ReportRefSchema = z.strictObject({
  folder: FolderPathSchema,
  model: Name,
  name: Name,
});
export type ReportRef = z.infer<typeof ReportRefSchema>;

type Json = Record<string, unknown>;
const record = (v: unknown): Json | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined;

/**
 * A report definition as bundled: the saved shape, except that a drill-through to a report names
 * it (`ReportRefSchema`) and image blocks carry no image id. The rest is checked on import by the
 * normal report rules once references are resolved.
 */
export const BundleReportDefinitionSchema = z
  .record(z.string(), z.unknown())
  .superRefine((def, ctx) => {
    if (!Array.isArray(def.blocks)) {
      ctx.addIssue({ code: "custom", path: ["blocks"], message: "A report needs a blocks list" });
      return;
    }
    for (const [i, value] of def.blocks.entries()) {
      const block = record(value);
      if (!block) continue;
      if (block.type === "image" && "imageId" in block)
        ctx.addIssue({
          code: "custom",
          path: ["blocks", i, "imageId"],
          message: "Bundled image blocks can't name an image",
        });
      const through = record(block.drillThrough);
      if (through && "report" in through) {
        const ref = ReportRefSchema.safeParse(through.report);
        if (!ref.success)
          ctx.addIssue({
            code: "custom",
            path: ["blocks", i, "drillThrough", "report"],
            message: "A drill-through names its report by folder, model and name",
          });
      }
    }
  });

export const BundleReportSchema = z.strictObject({
  name: Name,
  description: z.string().max(2000).nullable(),
  model: Name,
  folder: FolderPathSchema,
  tags: ReportTagsSchema,
  definition: BundleReportDefinitionSchema,
});
export type BundleReport = z.infer<typeof BundleReportSchema>;

export const DefinitionsBundleSchema = z
  .strictObject({
    format: z.literal(DEFINITIONS_FORMAT),
    sources: z.array(BundleSourceSchema).max(MAX_BUNDLE_MODELS * 20),
    models: z
      .array(BundleModelSchema)
      .max(MAX_BUNDLE_MODELS, `A bundle holds at most ${MAX_BUNDLE_MODELS} models`),
    reports: z
      .array(BundleReportSchema)
      .max(MAX_BUNDLE_REPORTS, `A bundle holds at most ${MAX_BUNDLE_REPORTS} reports`),
  })
  .superRefine((b, ctx) => {
    const keys = new Set<string>();
    for (const [i, s] of b.sources.entries()) {
      if (keys.has(s.key))
        ctx.addIssue({
          code: "custom",
          path: ["sources", i, "key"],
          message: `Source key "${s.key}" is listed twice`,
        });
      keys.add(s.key);
    }
    for (const [i, m] of b.models.entries()) {
      const aliases = new Set<string>();
      const used = new Set<string>();
      for (const [j, s] of m.sources.entries()) {
        if (!keys.has(s.source))
          ctx.addIssue({
            code: "custom",
            path: ["models", i, "sources", j, "source"],
            message: `Source key "${s.source}" is not in the bundle's sources`,
          });
        if (aliases.has(s.alias) || used.has(s.source))
          ctx.addIssue({
            code: "custom",
            path: ["models", i, "sources", j],
            message: "A model binds each alias and each source once",
          });
        aliases.add(s.alias);
        used.add(s.source);
      }
    }
  });
export type DefinitionsBundle = z.infer<typeof DefinitionsBundleSchema>;

export const ExportDefinitionsRequestSchema = z.union([
  z.strictObject({ all: z.literal(true) }),
  z
    .strictObject({
      models: z.array(z.uuid()).max(MAX_BUNDLE_MODELS).optional(),
      reports: z.array(z.uuid()).max(MAX_BUNDLE_REPORTS).optional(),
    })
    .refine((r) => (r.models?.length ?? 0) + (r.reports?.length ?? 0) > 0, {
      message: "Choose at least one model or report",
    }),
]);
export type ExportDefinitionsRequest = z.infer<typeof ExportDefinitionsRequestSchema>;

export const FolderMapEntrySchema = z.strictObject({
  from: FolderPathSchema,
  to: FolderPathSchema,
});
export type FolderMapEntry = z.infer<typeof FolderMapEntrySchema>;

export const PreviewImportRequestSchema = z.strictObject({
  bundle: z.string().min(1),
  sourceMap: z
    .record(z.string().min(1).max(600), z.uuid())
    .refine((m) => Object.keys(m).length <= MAX_SOURCE_MAP, "Too many source map entries")
    .optional(),
  folderMap: z
    .array(FolderMapEntrySchema)
    .max(MAX_FOLDER_MAP)
    .refine((entries) => {
      const seen = new Set(entries.map((e) => folderPathKey(e.from)));
      return seen.size === entries.length;
    }, "Two folder map entries start from the same folder")
    .optional(),
});
export type PreviewImportRequest = z.infer<typeof PreviewImportRequestSchema>;

export const ApplyImportRequestSchema = PreviewImportRequestSchema.extend({
  planId: z.string().regex(/^[0-9a-f]{64}$/, "Preview the import first"),
});
export type ApplyImportRequest = z.infer<typeof ApplyImportRequestSchema>;

export const PLAN_ACTIONS = ["create", "update", "unchanged"] as const;
export type PlanAction = (typeof PLAN_ACTIONS)[number];

export const PlanSourceSchema = z.object({
  key: z.string(),
  kind: z.enum(SOURCE_KINDS),
  path: z.string(),
  sourceId: z.string().nullable(),
  sourceName: z.string().nullable(),
  matchedBy: z.enum(["map", "default"]).nullable(),
});
export type PlanSource = z.infer<typeof PlanSourceSchema>;

export const PlanItemSchema = z.object({
  kind: z.enum(["model", "report"]),
  name: z.string(),
  /** Reports: their model's name. */
  model: z.string().optional(),
  /** Reports: their folder after mapping; may be too deep, which is then a problem. */
  folder: z.array(z.string()).min(1).optional(),
  action: z.enum(PLAN_ACTIONS),
  targetId: z.string().nullable(),
  problems: z.array(ProblemSchema),
  warnings: z.array(z.string()),
});
export type PlanItem = z.infer<typeof PlanItemSchema>;

export const ImportPlanSchema = z.object({
  planId: z.string(),
  sources: z.array(PlanSourceSchema),
  folders: z.array(z.object({ path: FolderPathSchema, exists: z.boolean() })),
  items: z.array(PlanItemSchema),
  /** Problems with the bundle as a whole, not one item. */
  problems: z.array(ProblemSchema),
  hasProblems: z.boolean(),
});
export type ImportPlan = z.infer<typeof ImportPlanSchema>;

export const ImportResultSchema = z.object({
  items: z.array(
    z.object({
      kind: z.enum(["model", "report"]),
      name: z.string(),
      action: z.enum(PLAN_ACTIONS),
      id: z.string(),
    }),
  ),
  counts: z.object({
    created: z.number().int(),
    updated: z.number().int(),
    unchanged: z.number().int(),
    foldersCreated: z.number().int(),
  }),
});
export type ImportResult = z.infer<typeof ImportResultSchema>;

/** A folder path compared ignoring case, as folder names are. */
export function folderPathKey(path: readonly string[]): string {
  return JSON.stringify(path.map((p) => p.toLowerCase()));
}

/** `/Shared/Finance` for display. Names holding `/` show as they are. */
export const folderPathLabel = (path: readonly string[]) => `/${path.join("/")}`;

/** Parses `/Shared/Finance` typed in a form; empty names are dropped. */
export function parseFolderPathLabel(text: string): string[] {
  return text
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);
}
