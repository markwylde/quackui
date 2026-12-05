import { z } from "zod";

export const SOURCE_STATUSES = ["pending", "ready", "missing", "error"] as const;
export const SourceStatusSchema = z.enum(SOURCE_STATUSES);
export type SourceStatus = z.infer<typeof SourceStatusSchema>;

export const SourceLocationSchema = z.enum(["data", "uploads"]);
export type SourceLocation = z.infer<typeof SourceLocationSchema>;

export const SOURCE_FORMATS = ["duckdb", "parquet", "csv"] as const;
export const SourceFormatSchema = z.enum(SOURCE_FORMATS);
export type SourceFormat = z.infer<typeof SourceFormatSchema>;

/** One character that is not a line break (tab allowed). */
const csvChar = z
  .string()
  .length(1, "Use exactly one character")
  .refine((c) => c !== "\n" && c !== "\r", "Line breaks can't be used");
const csvText = (max: number) =>
  z
    .string()
    .max(max)
    .refine((t) => !/[\r\n]/.test(t), "Line breaks can't be used");

export const CSV_ENCODINGS = ["utf-8", "utf-16", "latin-1"] as const;

/** What an admin chose for reading a CSV source. A missing key means "detect" (or DuckDB's default). */
export const CsvSettingsSchema = z
  .strictObject({
    delimiter: csvChar.optional(),
    quote: csvChar.optional(),
    escape: csvChar.optional(),
    header: z.boolean().optional(),
    skipRows: z.number().int().min(0).max(1000).optional(),
    nullString: csvText(32).optional(),
    decimalSeparator: z.enum([".", ","]).optional(),
    dateFormat: csvText(64).min(1).optional(),
    timestampFormat: csvText(64).min(1).optional(),
    encoding: z.enum(CSV_ENCODINGS).optional(),
    allText: z.boolean().optional(),
  })
  .superRefine((s, ctx) => {
    if (s.delimiter !== undefined && s.delimiter === s.quote)
      ctx.addIssue({
        code: "custom",
        path: ["quote"],
        message: "The quote must differ from the delimiter",
      });
    if (s.delimiter !== undefined && s.delimiter === s.escape)
      ctx.addIssue({
        code: "custom",
        path: ["escape"],
        message: "The escape must differ from the delimiter",
      });
  });
export type CsvSettings = z.infer<typeof CsvSettingsSchema>;

export const UpdateCsvSettingsRequestSchema = z.strictObject({ settings: CsvSettingsSchema });
export type UpdateCsvSettingsRequest = z.infer<typeof UpdateCsvSettingsRequestSchema>;

/** Column types the CSV sniffer produces; anything else in a recorded dialect is refused. */
const CSV_TYPE =
  /^(BOOLEAN|TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|FLOAT|DOUBLE|DATE|TIME|TIMESTAMP|TIMESTAMP WITH TIME ZONE|VARCHAR|DECIMAL\(\d{1,2},\d{1,2}\))$/;

/** The dialect, without columns, as it is shown: it can't name a column column security hides. */
export const CsvDialectSummarySchema = z.strictObject({
  delimiter: z.string().max(1),
  quote: z.string().max(1),
  escape: z.string().max(1),
  newLine: z.enum(["\n", "\r\n", "\r"]),
  skipRows: z.number().int().min(0),
  header: z.boolean(),
  dateFormat: z.string().max(64).nullable(),
  timestampFormat: z.string().max(64).nullable(),
  decimalSeparator: z.enum([".", ","]),
  nullString: z.string().max(32),
  encoding: z.enum(CSV_ENCODINGS),
});
export type CsvDialectSummary = z.infer<typeof CsvDialectSummarySchema>;

/** What a CSV source was last read with: queries read it with exactly this. */
export const CsvDialectSchema = CsvDialectSummarySchema.extend({
  columns: z
    .array(z.strictObject({ name: z.string().min(1).max(255), type: z.string().regex(CSV_TYPE) }))
    .min(1)
    .max(2048),
});
export type CsvDialect = z.infer<typeof CsvDialectSchema>;

/** Statistic value on the wire: numbers when exact in JS, strings for BIGINT/DECIMAL/temporal. */
/** Escape one identifier part so dotted names can't collide ("a.b"."c" vs "a"."b.c"). */
export const keyPart = (s: string) => s.replaceAll("%", "%25").replaceAll(".", "%2E");

/** Key of a table inside one catalog, e.g. in `CatalogStats.columns`. */
export const tableKey = (schema: string, table: string) => `${keyPart(schema)}.${keyPart(table)}`;

export const StatValueSchema = z.union([z.number(), z.string(), z.boolean(), z.null()]);

export const ColumnSchema = z.object({
  name: z.string(),
  type: z.string(),
  nullable: z.boolean(),
  comment: z.string().nullable(),
  /** False for types QuackUI cannot model (LIST, STRUCT, MAP, BLOB...). */
  supported: z.boolean(),
});
export type CatalogColumn = z.infer<typeof ColumnSchema>;

export const ForeignKeySchema = z.object({
  columns: z.array(z.string()).min(1),
  refSchema: z.string(),
  refTable: z.string(),
  refColumns: z.array(z.string()).min(1),
});
export type ForeignKey = z.infer<typeof ForeignKeySchema>;

export const CatalogTableSchema = z.object({
  schema: z.string(),
  name: z.string(),
  comment: z.string().nullable(),
  rowCount: z.number().int().nonnegative(),
  columns: z.array(ColumnSchema),
  primaryKey: z.array(z.string()).nullable(),
  uniqueKeys: z.array(z.array(z.string())),
  foreignKeys: z.array(ForeignKeySchema),
});
export type CatalogTable = z.infer<typeof CatalogTableSchema>;

/** Structure only: this is what the schema fingerprint is computed from (minus comments). */
export const CatalogSchema = z.object({
  tables: z.array(CatalogTableSchema),
});
export type Catalog = z.infer<typeof CatalogSchema>;

export const ColumnStatsSchema = z.object({
  approxDistinct: z.number().nullable(),
  nullFraction: z.number().nullable(),
  min: StatValueSchema,
  max: StatValueSchema,
  /** Exact uniqueness, computed only for join-target candidates. */
  unique: z.boolean().optional(),
});
export type ColumnStats = z.infer<typeof ColumnStatsSchema>;

/** A functional-dependency check: (child + qualifiers) -> parent holds in the data. */
export const DependencySchema = z.object({
  table: z.string(),
  child: z.string(),
  parent: z.string(),
  qualifiers: z.array(z.string()),
  holds: z.boolean(),
  exact: z.boolean(),
});
export type Dependency = z.infer<typeof DependencySchema>;

export const CATALOG_EVIDENCE_VERSION = 1;

export const CatalogStatsSchema = z.object({
  evidenceVersion: z.number().int().positive().optional(),
  /** key: "schema.table" -> column -> stats */
  columns: z.record(z.string(), z.record(z.string(), ColumnStatsSchema)),
  dependencies: z.array(DependencySchema),
  sampled: z.boolean(),
});
export type CatalogStats = z.infer<typeof CatalogStatsSchema>;

export const SourceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  location: SourceLocationSchema,
  /** From the registered file name. */
  format: SourceFormatSchema,
  relativePath: z.string(),
  sizeBytes: z.number().nullable(),
  status: SourceStatusSchema,
  error: z.string().nullable(),
  fingerprint: z.string().nullable(),
  tableCount: z.number().int().nullable(),
  lastScannedAt: z.string().nullable(),
  introspectedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Source = z.infer<typeof SourceSchema>;

export const SourceListResponseSchema = z.object({
  sources: z.array(SourceSchema),
  scanning: z.boolean(),
});
export type SourceListResponse = z.infer<typeof SourceListResponseSchema>;

/**
 * On the wire a table's row count may be withheld: non-admins don't get statistics of tables a
 * row-secured model uses (add-row-level-security D10). `packages/catalog` keeps it required.
 */
export const WireCatalogTableSchema = CatalogTableSchema.extend({
  rowCount: z.number().int().nonnegative().optional(),
});
export type WireCatalogTable = z.infer<typeof WireCatalogTableSchema>;
export const WireCatalogSchema = z.object({ tables: z.array(WireCatalogTableSchema) });

export const SourceDetailResponseSchema = z.object({
  source: SourceSchema,
  catalog: WireCatalogSchema.nullable(),
  stats: CatalogStatsSchema.nullable(),
  /** Tables ("schema.table") whose statistics were withheld from the caller. */
  withheldStats: z.array(z.string()).optional(),
  /** CSV sources only: the saved read settings and what the last read detected. */
  csv: z
    .object({ settings: CsvSettingsSchema, dialect: CsvDialectSummarySchema.nullable() })
    .nullable()
    .optional(),
});
export type SourceDetailResponse = z.infer<typeof SourceDetailResponseSchema>;

export const SourceResponseSchema = z.object({ source: SourceSchema });

export const UploadSourceResponseSchema = SourceResponseSchema.extend({
  scanWarning: z.string().optional(),
});
export type UploadSourceResponse = z.infer<typeof UploadSourceResponseSchema>;

/** Characters allowed in uploaded file names (after sanitising). */
export const UPLOAD_NAME_MAX = 200;
