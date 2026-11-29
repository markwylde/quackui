/** Column-level security: protections, effective column access and the admin API. */
import { z } from "zod";
import { AliasSchema, type TableRef } from "./models.ts";

export const COLUMN_LEVELS = ["full", "masked"] as const;
export const ColumnLevelSchema = z.enum(COLUMN_LEVELS);
/** What a grant gives; without one a protected column is hidden. */
export type ColumnLevel = z.infer<typeof ColumnLevelSchema>;

/** Shown wherever a masked value would be. */
export const MASK = "•••";

/** A physical column, by the alias its source has in a model version. */
export const ColumnRefSchema = z.object({
  alias: AliasSchema,
  schema: z.string().min(1),
  table: z.string().min(1),
  column: z.string().min(1),
});
export type ColumnRef = z.infer<typeof ColumnRefSchema>;

/**
 * The columns a user doesn't have in full: a required input of the query compiler, never part
 * of a spec.
 */
export type ColumnAccess = { hidden: ColumnRef[]; masked: ColumnRef[] };

/** Every column in full. */
export const ALL_COLUMNS: ColumnAccess = { hidden: [], masked: [] };

export const columnKey = (table: TableRef, column: string) =>
  JSON.stringify([table.alias, table.schema, table.table, column]);
export const columnRefKey = (c: ColumnRef) => columnKey(c, c.column);

const Name = z.string().min(1).max(1000);
const SourceColumnSchema = z.object({ schema: Name, table: Name, column: Name });
export type SourceColumn = z.infer<typeof SourceColumnSchema>;

export const ColumnGrantSchema = z.object({ groupId: z.uuid(), level: ColumnLevelSchema });

export const PutColumnSecurityRequestSchema = SourceColumnSchema.extend({
  /** The whole list of grants; null removes the protection. */
  grants: z
    .array(ColumnGrantSchema)
    .max(1000)
    .refine((g) => new Set(g.map((x) => x.groupId.toLowerCase())).size === g.length, {
      message: "A group can have one grant on a column",
    })
    .nullable(),
  /** The policy revision the caller saw: 409 `stale_revision` if it has changed. */
  expectedRevision: z.number().int().nonnegative().optional(),
});
export type PutColumnSecurityRequest = z.infer<typeof PutColumnSecurityRequestSchema>;

export const ColumnProtectionSchema = SourceColumnSchema.extend({
  grants: z.array(ColumnGrantSchema.extend({ groupName: z.string() })),
  /** The source's catalog no longer has the column: models over it can't be saved. */
  missing: z.boolean(),
  /** Names of the models whose current version reads the table. */
  models: z.array(z.string()),
});
export type ColumnProtection = z.infer<typeof ColumnProtectionSchema>;

export const ColumnSecurityResponseSchema = z.object({
  sourceId: z.uuid(),
  sourceName: z.string(),
  policyRevision: z.number().int(),
  protections: z.array(ColumnProtectionSchema),
});
export type ColumnSecurityResponse = z.infer<typeof ColumnSecurityResponseSchema>;

export const ColumnPreviewResponseSchema = z.object({
  userId: z.uuid(),
  hidden: z.array(SourceColumnSchema),
  masked: z.array(SourceColumnSchema),
});
export type ColumnPreviewResponse = z.infer<typeof ColumnPreviewResponseSchema>;
