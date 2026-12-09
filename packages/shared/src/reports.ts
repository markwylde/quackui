import { z } from "zod";
import { CALC_LIMITS, CalculationSchema } from "./calculations.ts";
import { CHART_PRESETS, ChartConfigV1Schema } from "./chart-config.ts";
import { chartOptionBytes, chartOptionLimits } from "./chart-option-safety.ts";
import { CHART_TEMPLATE_IDS, ChartBindingsSchema } from "./chart-templates.ts";
import {
  ConditionalSchema,
  HighlightRuleSchema,
  MAX_RULES,
  MeasureFormatSchema,
} from "./conditional.ts";
import {
  BlockLayoutSchema,
  DEFAULT_TAB,
  type LEGACY_WIDTHS,
  normalizeDefinition,
  ReportLayoutSchema,
} from "./layout.ts";

type LegacyWidth = keyof typeof LEGACY_WIDTHS;

import { NEW_FORMAT_KINDS, type ValueFormat, ValueFormatSchema } from "./formats.ts";
import { ProblemSchema } from "./models.ts";
import { isPeriodToken, WRITE_FEATURES } from "./periods.ts";
import {
  FILTER_OPS,
  FilterSchema,
  FilterValueSchema,
  MAX_QUERY_FILTERS,
  SortSchema,
  TimeZoneSchema,
} from "./query.ts";

export const MAX_REPORT_BLOCKS = 60;
export const MAX_TAB_BLOCKS = 20;
export const MAX_REPORT_TABS = 10;
export const MAX_TAB_NAME = 100;
export const MAX_TEXT_LENGTH = 5_000;
export const MAX_IMAGE_ALT = 300;
export const MAX_REPORT_FILTERS = 20;
export const MAX_BLOCK_FILTERS = 20;
export const MAX_BLOCK_FIELDS = 50;
export const MAX_BLOCK_LIMIT = 10_000;
export const DEFAULT_TABLE_LIMIT = 250;

const Id = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, "Use letters, digits, _ or -");
const FieldId = z.string().min(1).max(320);
const Fields = z.array(FieldId).max(MAX_BLOCK_FIELDS);
const Limit = z.number().int().min(1).max(MAX_BLOCK_LIMIT);

/** Operators a prompt can ask for: those that take values. */
export const PROMPT_OPS = FILTER_OPS.filter((op) => op !== "is_null" && op !== "not_null");

export const ReportFilterSchema = FilterSchema.extend({
  id: Id,
  /** For a prompt, `values` is the default; empty or absent means no default. */
  prompt: z.object({ label: z.string().trim().min(1).max(200), required: z.boolean() }).optional(),
});
export type ReportFilter = z.infer<typeof ReportFilterSchema>;

/** What every block has: content blocks (text, images) have nothing else in common. */
const ContentBase = {
  id: Id,
  /** The tab the block is on. Block ids are unique across the whole report. */
  tabId: Id,
  title: z.string().trim().max(200).optional(),
  layout: BlockLayoutSchema,
};

/** Rows listed by Show rows when the author sets no limit (drill-through). */
export const DEFAULT_DRILL_THROUGH_LIMIT = 500;
export const MAX_DRILL_THROUGH_COLUMNS = 50;

/**
 * What a reader gets from a cell, mark or KPI value (drill-through): the detail rows in the
 * chosen columns, or another report filtered to the clicked context.
 */
export const DrillThroughSchema = z.union([
  z.strictObject({
    columns: z.array(FieldId).min(1).max(MAX_DRILL_THROUGH_COLUMNS),
    /** Absent: DEFAULT_DRILL_THROUGH_LIMIT. */
    limit: Limit.optional(),
  }),
  z.strictObject({ report: z.uuid().toLowerCase() }),
]);
export type DrillThrough = z.infer<typeof DrillThroughSchema>;

/** Context passed to a target report in its URL (drill-through D5). */
export const ThroughParamSchema = z.object({
  /** The report the reader came from. */
  from: z.string().max(64),
  filters: z.array(FilterSchema).max(MAX_QUERY_FILTERS),
});
export type ThroughParam = z.infer<typeof ThroughParamSchema>;

const BlockBase = {
  ...ContentBase,
  filters: z.array(FilterSchema).max(MAX_BLOCK_FILTERS).default([]),
  sort: z.array(SortSchema).max(MAX_BLOCK_FIELDS).default([]),
  /** Clicking a value in Reading selects it and filters the tab's other blocks (cross-filter). */
  crossFilter: z.literal(true).optional(),
  /** Not filtered by selections in the tab's other blocks. */
  ignoreCrossFilters: z.literal(true).optional(),
  /** Off when absent (drill-through). */
  drillThrough: DrillThroughSchema.optional(),
};

export const MIN_COLUMN_WIDTH = 40;
export const MAX_COLUMN_WIDTH = 1000;

/** How a table column shows its values; absent means Automatic (the model default, if any). */
export const ColumnFormatSchema = ValueFormatSchema;
export type ColumnFormat = ValueFormat;

export const COLUMN_ALIGNS = ["left", "center", "right"] as const;
export type ColumnAlign = (typeof COLUMN_ALIGNS)[number];

/** A table column: a field plus optional header text, width, format and alignment. */
const TableColumnObject = z.object({
  field: FieldId,
  /** Header text; empty means the field's label. */
  label: z.string().trim().max(200).optional(),
  width: z.number().int().min(MIN_COLUMN_WIDTH).max(MAX_COLUMN_WIDTH).optional(),
  format: ColumnFormatSchema.optional(),
  align: z.enum(COLUMN_ALIGNS).optional(),
  /** Highlight rules and a colour scale for the column's values. */
  conditional: ConditionalSchema.optional(),
});
export type TableColumn = z.infer<typeof TableColumnObject>;
/** A bare field id, as saved before column settings existed, reads as a column with none. */
export const TableColumnSchema = z.union([
  FieldId.transform((field): TableColumn => ({ field })),
  TableColumnObject,
]);

/** Column headers stay in view while the rows scroll. On unless saved as false. */
const FixedHeaders = z.boolean().optional();

export const DEFAULT_PAGE_SIZE = 250;
export const MIN_PAGE_SIZE = 10;
export const MAX_PAGE_SIZE = 1000;
/** Rows per page: a number, or "all" for no paging. Unset means DEFAULT_PAGE_SIZE. */
export const PageSizeSchema = z.union([
  z.literal("all"),
  z.number().int().min(MIN_PAGE_SIZE).max(MAX_PAGE_SIZE),
]);
export type PageSize = z.infer<typeof PageSizeSchema>;

/** The rows a table or crosstab shows per page; Infinity when paging is off. */
export const rowsPerPage = (block: { pageSize?: PageSize }): number =>
  block.pageSize === "all" ? Number.POSITIVE_INFINITY : (block.pageSize ?? DEFAULT_PAGE_SIZE);

export const TableBlockSchema = z.object({
  ...BlockBase,
  type: z.literal("table"),
  columns: z.array(TableColumnSchema).max(MAX_BLOCK_FIELDS).default([]),
  limit: Limit.optional(),
  pageSize: PageSizeSchema.optional(),
  fixedHeaders: FixedHeaders,
});
export type TableBlock = z.infer<typeof TableBlockSchema>;

export const ChartBlockSchema = z.object({
  ...BlockBase,
  type: z.literal("chart"),
  chart: z.enum(CHART_TEMPLATE_IDS).default("column"),
  chartConfig: ChartConfigV1Schema.optional(),
  bindings: ChartBindingsSchema.optional(),
  unavailableChart: z.object({ reason: z.enum(["template", "configuration", "asset"]) }).optional(),
  category: FieldId.nullable().default(null),
  series: FieldId.nullable().default(null),
  measures: Fields.default([]),
  limit: Limit.optional(),
  /** Value formats by field id (add-number-formats); absent fields use their model default. */
  fieldFormats: z.record(FieldId, ValueFormatSchema).optional(),
});
export type ChartBlock = z.infer<typeof ChartBlockSchema>;

export const CrosstabBlockSchema = z.object({
  ...BlockBase,
  type: z.literal("crosstab"),
  rows: Fields.default([]),
  columns: Fields.default([]),
  measures: Fields.default([]),
  /** Conditional formatting by measure; keys are always in `measures`. */
  measureFormats: z.record(FieldId, MeasureFormatSchema).optional(),
  /** Value formats by field id (rows, columns and measures); absent fields use their model default. */
  fieldFormats: z.record(FieldId, ValueFormatSchema).optional(),
  totals: z
    .object({ rows: z.boolean(), columns: z.boolean(), grand: z.boolean() })
    .default({ rows: false, columns: false, grand: false }),
  /** Shows only the first N row combinations; totals still cover every row. */
  limit: Limit.optional(),
  pageSize: PageSizeSchema.optional(),
  fixedHeaders: FixedHeaders,
});
export type CrosstabBlock = z.infer<typeof CrosstabBlockSchema>;

export const KPI_COMPARISONS = ["period", "year"] as const;
export type KpiComparisonKind = (typeof KPI_COMPARISONS)[number];
export const KPI_BETTER = ["higher", "lower"] as const;

/** A KPI's target: a fixed number, or another measure. */
export const KpiTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("value"), value: z.number().finite() }),
  z.strictObject({ kind: z.literal("measure"), field: FieldId }),
]);
export type KpiTarget = z.infer<typeof KpiTargetSchema>;

/**
 * Compare with an earlier period (kpi-tiles D2): every period filter on `field`, including
 * `period` when set, is shifted back by a period or a year.
 */
export const KpiComparisonSchema = z.strictObject({
  field: FieldId,
  period: z.string().refine(isPeriodToken, "Not a period").optional(),
  against: z.enum(KPI_COMPARISONS),
});
export type KpiComparison = z.infer<typeof KpiComparisonSchema>;

/** A KPI value's highlight rules; one value has no range, so no colour scale. */
export const KpiConditionalSchema = z.strictObject({
  rules: z
    .array(HighlightRuleSchema)
    .max(MAX_RULES)
    .default([])
    .refine((rules) => new Set(rules.map((r) => r.id)).size === rules.length, {
      message: "Two rules share an id",
    }),
});

/** One measure as a headline value, with an optional target and comparison (kpi-tiles). */
export const KpiBlockSchema = z.object({
  ...BlockBase,
  type: z.literal("kpi"),
  measure: FieldId.nullable().default(null),
  target: KpiTargetSchema.optional(),
  comparison: KpiComparisonSchema.optional(),
  /** Which way is good; absent means higher. */
  better: z.enum(KPI_BETTER).optional(),
  /** The value's format; absent uses the measure's model default. */
  format: ValueFormatSchema.optional(),
  conditional: KpiConditionalSchema.optional(),
});
export type KpiBlock = z.infer<typeof KpiBlockSchema>;

/** Formatted text in a safe Markdown subset; it never queries. */
export const TextBlockSchema = z.object({
  ...ContentBase,
  type: z.literal("text"),
  markdown: z.string().max(MAX_TEXT_LENGTH).default(""),
});
export type TextBlock = z.infer<typeof TextBlockSchema>;

export const IMAGE_FITS = ["contain", "cover"] as const;
export type ImageFit = (typeof IMAGE_FITS)[number];

/** One of the report's uploaded images; it never queries. */
export const ImageBlockSchema = z.object({
  ...ContentBase,
  type: z.literal("image"),
  imageId: z.uuid().toLowerCase().nullable().default(null),
  alt: z.string().trim().max(MAX_IMAGE_ALT).default(""),
  decorative: z.boolean().default(false),
  fit: z.enum(IMAGE_FITS).default("contain"),
});
export type ImageBlock = z.infer<typeof ImageBlockSchema>;

export const BlockSchema = z.discriminatedUnion("type", [
  TableBlockSchema,
  ChartBlockSchema,
  CrosstabBlockSchema,
  KpiBlockSchema,
  TextBlockSchema,
  ImageBlockSchema,
]);
export const DataBlockSchema = z.discriminatedUnion("type", [
  TableBlockSchema,
  ChartBlockSchema,
  CrosstabBlockSchema,
  KpiBlockSchema,
]);
export type Block = z.infer<typeof BlockSchema>;
export type BlockInput = z.input<typeof BlockSchema>;
export type BlockType = Block["type"];
/** Blocks that query data, as opposed to text and images. */
export type DataBlock = TableBlock | ChartBlock | CrosstabBlock | KpiBlock;
export type DataBlockType = DataBlock["type"];
export type ContentBlock = TextBlock | ImageBlock;
export const isDataBlock = (block: Block): block is DataBlock =>
  block.type !== "text" && block.type !== "image";

const BLOCK_TYPE_NAME: Record<BlockType, string> = {
  table: "Table",
  chart: "Chart",
  crosstab: "Crosstab",
  kpi: "KPI",
  text: "Text",
  image: "Image",
};
export const blockTypeName = (type: BlockType): string => BLOCK_TYPE_NAME[type];

/** Breaks a tab by one dimension, repeating its layout for each value. */
export const TabSectionSchema = z.object({
  field: FieldId,
  dir: z.enum(["asc", "desc"]).default("asc"),
});
export type TabSection = z.infer<typeof TabSectionSchema>;

export const ReportTabSchema = z.object({
  id: Id,
  name: z.string().trim().min(1).max(MAX_TAB_NAME),
  section: TabSectionSchema.optional(),
});
export type ReportTab = z.infer<typeof ReportTabSchema>;

const ReportDefinitionObject = z
  .object({
    filters: z.array(ReportFilterSchema).max(MAX_REPORT_FILTERS).default([]),
    layout: ReportLayoutSchema.default({ mode: "free", snap: true }),
    tabs: z.array(ReportTabSchema).min(1).max(MAX_REPORT_TABS),
    blocks: z.array(BlockSchema).max(MAX_REPORT_BLOCKS),
    /** IANA zone that decides period dates for every viewer; absent means UTC. */
    timeZone: TimeZoneSchema.optional(),
    /** The report's own calculations (add-calculated-fields); absent reads as none. */
    calculations: z.array(CalculationSchema).max(CALC_LIMITS.reportCalculations).optional(),
  })
  .superRefine(({ tabs, blocks }, ctx) => {
    for (const tab of tabs)
      if (blocks.filter((b) => b.tabId === tab.id).length > MAX_TAB_BLOCKS)
        ctx.addIssue({
          code: "custom",
          path: ["blocks"],
          message: `A tab holds at most ${MAX_TAB_BLOCKS} blocks`,
        });
    let bytes = 0;
    for (const [index, block] of blocks.entries()) {
      if (block.type !== "chart" || !block.chartConfig) continue;
      bytes += chartOptionBytes(block.chartConfig);
      if (bytes > chartOptionLimits.reportBytes) {
        ctx.addIssue({
          code: "custom",
          path: ["blocks", index, "chartConfig"],
          message: `Combined report chart settings exceed ${chartOptionLimits.reportBytes} bytes`,
        });
        return;
      }
    }
  });

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function unsupportedChart(value: unknown): ChartBlock["unavailableChart"] {
  const block = record(value);
  if (block?.type !== "chart") return undefined;
  if (
    block.chart !== undefined &&
    !(CHART_TEMPLATE_IDS as readonly unknown[]).includes(block.chart)
  )
    return { reason: "template" };
  if (block.chartConfig === undefined) return undefined;
  const config = record(block.chartConfig);
  if (
    config?.version !== 1 ||
    config.templateRevision !== 1 ||
    !(CHART_PRESETS as readonly unknown[]).includes(config.preset) ||
    (config.renderer !== undefined && config.renderer !== "canvas" && config.renderer !== "svg")
  )
    return { reason: "configuration" };
  if (config.asset === undefined) return undefined;
  const asset = record(config.asset);
  if (
    asset?.revision !== 1 ||
    (asset.kind !== "inline" && (asset.kind !== "builtin" || asset.id !== "world"))
  )
    return { reason: "asset" };
}

function readDefinition(input: unknown): unknown {
  const definition = record(normalizeDefinition(input));
  if (!definition || !Array.isArray(definition.blocks)) return definition ?? input;
  return {
    ...definition,
    blocks: definition.blocks.map((value) => {
      const unavailableChart = unsupportedChart(value);
      if (!unavailableChart) return value;
      const block = record(value);
      return {
        type: "chart",
        id: block?.id,
        tabId: block?.tabId,
        title: block?.title,
        layout: block?.layout,
        unavailableChart,
      };
    }),
  };
}

/** Definitions from before layouts (blocks with `width`) are laid out on read. */
export const ReportDefinitionReadSchema = z.preprocess(readDefinition, ReportDefinitionObject);
export const ReportDefinitionSchema = z.preprocess(
  normalizeDefinition,
  ReportDefinitionObject.superRefine(({ blocks }, ctx) => {
    for (const [index, block] of blocks.entries()) {
      if (block.type === "chart" && block.unavailableChart)
        ctx.addIssue({
          code: "custom",
          path: ["blocks", index],
          message: "Reload or upgrade the editor before saving an unavailable chart",
        });
    }
  }),
);
export type ReportDefinition = z.infer<typeof ReportDefinitionObject>;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** Input accepted on save: a block's layout may be left out (it is placed), `width` is legacy. */
export type BlockLayoutInput = DistributiveOmit<BlockInput, "layout" | "tabId"> & {
  /** Left out: the first tab. */
  tabId?: string;
  layout?: z.input<typeof BlockLayoutSchema>;
  width?: LegacyWidth;
};
export type ReportDefinitionInput = Omit<
  z.input<typeof ReportDefinitionObject>,
  "blocks" | "tabs"
> & {
  /** Left out: one tab holding every block. */
  tabs?: z.input<typeof ReportTabSchema>[];
  blocks: BlockLayoutInput[];
};

export const ReportProblemSchema = ProblemSchema.extend({
  blockId: z.string().optional(),
  filterId: z.string().optional(),
  tabId: z.string().optional(),
});
export type ReportProblem = z.infer<typeof ReportProblemSchema>;

/** Limits on the images uploaded to a report. */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_SIDE = 4096;
export const MAX_REPORT_IMAGES = 50;
export const MAX_REPORT_IMAGE_BYTES = 20 * 1024 * 1024;

export const ReportImageSchema = z.object({
  id: z.uuid(),
  mime: z.enum(IMAGE_TYPES),
  width: z.number().int(),
  height: z.number().int(),
  size: z.number().int(),
});
export type ReportImage = z.infer<typeof ReportImageSchema>;
export const ReportImageResponseSchema = z.object({ image: ReportImageSchema });

const Name = z.string().trim().min(1).max(200);
const Description = z.string().trim().max(2000).nullable().optional();

/**
 * Report features the saving client can round-trip (design D6). Unknown names are kept so a
 * newer client's declaration passes through; the server only checks the ones it knows.
 */
const WriteFeaturesSchema = z.array(z.string().min(1).max(64)).max(64).optional();
export const CLIENT_WRITE_FEATURES: string[] = [...WRITE_FEATURES];

/** Free text and values in a definition: never field references. */
const TEXT_KEYS = new Set([
  "title",
  "label",
  "description",
  "name",
  "values",
  "prompt",
  "text",
  "note",
  "markdown",
  "alt",
]);

/** True when any string in a field-reference position names a model calculation. */
function refersToModelCalc(v: unknown, key?: string): boolean {
  if (key && TEXT_KEYS.has(key)) return false;
  if (typeof v === "string") return v.startsWith("mc:");
  if (Array.isArray(v)) return v.some((x) => refersToModelCalc(x));
  const r = record(v);
  return !!r && Object.entries(r).some(([k, x]) => refersToModelCalc(x, k));
}

/** True for a raw block with any conditional formatting. */
function usesConditional(value: unknown): boolean {
  const block = record(value);
  if (!block) return false;
  return (
    Object.keys(record(block.measureFormats) ?? {}).length > 0 ||
    (Array.isArray(block.columns) &&
      block.columns.some((c) => record(record(c)?.conditional) !== undefined))
  );
}

/** True for a raw block using a value format that older clients can't keep. */
function usesValueFormats(value: unknown): boolean {
  const block = record(value);
  if (!block) return false;
  return (
    Object.keys(record(block.fieldFormats) ?? {}).length > 0 ||
    (Array.isArray(block.columns) &&
      block.columns.some((c) =>
        (NEW_FORMAT_KINDS as readonly unknown[]).includes(record(record(c)?.format)?.kind),
      ))
  );
}

/** Write features a stored or submitted definition uses, read from raw JSON. */
export function writeFeaturesUsed(definition: unknown): string[] {
  const def = record(definition);
  if (!def) return [];
  const filters = (v: unknown) => (Array.isArray(v) ? v : []);
  const blocks = filters(def.blocks);
  const usesPeriod =
    filters(def.filters).some((f) => record(f)?.op === "in_period") ||
    blocks.some((b) => filters(record(b)?.filters).some((f) => record(f)?.op === "in_period"));
  const usesIgnoreCase =
    filters(def.filters).some((f) => record(f)?.ignoreCase === true) ||
    blocks.some((b) => filters(record(b)?.filters).some((f) => record(f)?.ignoreCase === true));
  const tabs = filters(def.tabs).map(record);
  const usesContent =
    tabs.length > 1 ||
    tabs.some((t) => t?.section !== undefined || t?.name !== DEFAULT_TAB.name) ||
    blocks.some((b) => ["text", "image"].includes(String(record(b)?.type)));
  // Report calculations, or any field reference to a model calculation (`mc:` ids).
  const usesCalcs = filters(def.calculations).length > 0 || refersToModelCalc(definition);
  return [
    ...(usesPeriod || def.timeZone !== undefined ? ["relativeDates"] : []),
    ...(usesCalcs ? ["calculations"] : []),
    ...(blocks.some(usesConditional) ? ["conditionalFormatting"] : []),
    ...(usesContent ? ["reportContent"] : []),
    ...(usesIgnoreCase ? ["caseInsensitiveFilters"] : []),
    ...(blocks.some(usesValueFormats) ? ["valueFormats"] : []),
    ...(blocks.some((b) => record(b)?.type === "kpi") ? ["kpiTiles"] : []),
    ...(blocks.some(
      (b) => record(b)?.crossFilter === true || record(b)?.ignoreCrossFilters === true,
    )
      ? ["crossFilters"]
      : []),
    ...(blocks.some((b) => record(b)?.drillThrough !== undefined) ? ["drillThrough"] : []),
  ];
}

/** Write features a stored or submitted model definition uses, read from raw JSON. */
export function modelWriteFeaturesUsed(definition: unknown): string[] {
  const def = record(definition);
  if (!def) return [];
  const items = [def.dimensions, def.measures].flatMap((v) => (Array.isArray(v) ? v : []));
  return [
    ...(Array.isArray(def.calculations) && def.calculations.length > 0 ? ["calculations"] : []),
    ...(items.some((item) => record(record(item)?.format) !== undefined) ? ["valueFormats"] : []),
  ];
}

export const CreateReportRequestSchema = z.object({
  name: Name,
  description: Description,
  modelId: z.uuid(),
  /** The folder to create it in; the creator's My reports when left out. */
  folderId: z.uuid().optional(),
  chartWriteVersion: z.number().int().optional(),
  writeFeatures: WriteFeaturesSchema,
  definition: ReportDefinitionSchema.optional(),
});
export type CreateReportRequest = z.input<typeof CreateReportRequestSchema>;

export const UpdateReportRequestSchema = z.object({
  name: Name,
  description: Description,
  definition: ReportDefinitionSchema,
  revision: z.number().int().min(1),
  chartWriteVersion: z.number().int().optional(),
  writeFeatures: WriteFeaturesSchema,
});
export type UpdateReportRequest = z.input<typeof UpdateReportRequestSchema>;

const Person = z.object({ id: z.string(), displayName: z.string() }).nullable();

/** Tags on a report (report-favourites-tags-search). */
export const MAX_REPORT_TAGS = 10;
export const MAX_REPORT_TAG_LENGTH = 32;
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const ReportTag = z
  .string()
  .trim()
  .min(1, "A tag can’t be empty")
  .max(MAX_REPORT_TAG_LENGTH, `A tag is at most ${MAX_REPORT_TAG_LENGTH} characters`)
  .refine((t) => !CONTROL.test(t), "A tag can’t contain control characters or line breaks");

/** Drops repeats that differ only in case, keeping the first spelling. */
export function uniqueTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tags) {
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

/** A report's tags as submitted: trimmed, de-duplicated ignoring case, then at most 10. */
export const ReportTagsSchema = z
  .array(ReportTag)
  .max(50)
  .transform(uniqueTags)
  .refine((t) => t.length <= MAX_REPORT_TAGS, `A report has at most ${MAX_REPORT_TAGS} tags`);

export const SetReportTagsRequestSchema = z.object({
  tags: ReportTagsSchema,
  /** The tags the change was made from; a different current list answers 409 `stale_tags`. */
  expected: z.array(z.string().max(200)).max(50).optional(),
});
export type SetReportTagsRequest = z.input<typeof SetReportTagsRequestSchema>;

/** Longest report search query, in characters. */
export const MAX_REPORT_SEARCH = 200;

/** Where a search matched a report, in precedence order after the name. */
export const REPORT_MATCH_PLACES = [
  "name",
  "description",
  "tag",
  "tab",
  "title",
  "text",
  "image",
  "column",
  "prompt",
  "calculation",
] as const;
export type ReportMatchPlace = (typeof REPORT_MATCH_PLACES)[number];
export const ReportSearchMatchSchema = z.object({
  in: z.enum(REPORT_MATCH_PLACES),
  text: z.string(),
});
export type ReportSearchMatch = z.infer<typeof ReportSearchMatchSchema>;

export const ReportSummarySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  model: z.object({ id: z.uuid(), name: z.string() }),
  folder: z.object({ id: z.uuid(), name: z.string() }),
  /** The caller's effective access to the report. */
  permission: z.enum(["view", "edit"]),
  blockCount: z.number().int(),
  revision: z.number().int(),
  createdBy: Person,
  createdAt: z.string(),
  updatedBy: Person,
  updatedAt: z.string(),
  /** Shared tags, shown to everyone who can view the report. */
  tags: z.array(z.string()).default([]),
  /** Whether the report is the caller's favourite. */
  favourite: z.boolean().default(false),
  /** Where a search matched, only on search results. */
  match: ReportSearchMatchSchema.optional(),
});
export type ReportSummary = z.infer<typeof ReportSummarySchema>;

export const ReportDetailSchema = ReportSummarySchema.extend({
  definition: ReportDefinitionReadSchema,
  modelVersion: z.number().int(),
});
export type ReportDetail = z.infer<typeof ReportDetailSchema>;

export const ReportResponseSchema = z.object({ report: ReportDetailSchema });
export const ReportListResponseSchema = z.object({ reports: z.array(ReportSummarySchema) });

/** A kept revision of a report (report-version-history), without its definition. */
export const ReportRevisionSummarySchema = z.object({
  revision: z.number().int(),
  name: z.string(),
  createdBy: Person,
  createdAt: z.string(),
  /** The report's current revision. */
  current: z.boolean(),
});
export type ReportRevisionSummary = z.infer<typeof ReportRevisionSummarySchema>;

/** Kept revisions, newest first, and how many a report keeps. */
export const ReportRevisionListSchema = z.object({
  revisions: z.array(ReportRevisionSummarySchema),
  limit: z.number().int(),
});
export type ReportRevisionList = z.infer<typeof ReportRevisionListSchema>;

export const ReportRevisionSchema = ReportRevisionSummarySchema.extend({
  description: z.string().nullable(),
  definition: ReportDefinitionReadSchema,
});
export type ReportRevision = z.infer<typeof ReportRevisionSchema>;
export const ReportRevisionResponseSchema = z.object({ revision: ReportRevisionSchema });

/** Restore a kept revision as a new one, given the current revision the editor saw. */
export const RestoreReportRevisionRequestSchema = z.object({
  baseRevision: z.number().int().min(1),
});
export type RestoreReportRevisionRequest = z.infer<typeof RestoreReportRevisionRequestSchema>;

/** Prompt answers as carried in a viewer URL: values, or null to clear an optional prompt. */
export const PromptAnswerSchema = z.array(FilterValueSchema).max(1000).nullable();
export type PromptAnswer = z.infer<typeof PromptAnswerSchema>;

/** A new report: an empty free-form canvas. */
export const defaultDefinition = (): ReportDefinition => ({
  filters: [],
  layout: { mode: "free", snap: true },
  tabs: [{ ...DEFAULT_TAB }],
  blocks: [],
});
