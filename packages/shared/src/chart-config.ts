import { z } from "zod";
import { validateInlineChartAsset } from "./chart-asset-safety.ts";
import { type ChartJson, validateAuthoredChartOptions } from "./chart-option-safety.ts";

export const CHART_WRITE_VERSION = 1;
export const CHART_PRESETS = ["automatic", "legacy", "harbour", "orchid", "terracotta"] as const;
export type ChartPreset = (typeof CHART_PRESETS)[number];

export const ChartAssetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("builtin"), id: z.literal("world"), revision: z.literal(1) }),
  z
    .strictObject({
      kind: z.literal("inline"),
      revision: z.literal(1),
      featureKey: z.string().min(1).max(200),
      geometry: z.custom<ChartJson>(),
    })
    .superRefine(({ geometry, featureKey }, ctx) => {
      for (const { path, message } of validateInlineChartAsset(geometry, featureKey))
        ctx.addIssue({ code: "custom", path: ["geometry"], message: `${path} ${message}` });
    }),
]);
export type ChartAsset = z.infer<typeof ChartAssetSchema>;

export const AuthoredChartOptionsSchema = z
  .unknown()
  .superRefine((value, ctx) => {
    for (const { path, message } of validateAuthoredChartOptions(value))
      ctx.addIssue({ code: "custom", message: `${path} ${message}` });
  })
  .pipe(z.record(z.string(), z.json()));

export const ChartConfigV1Schema = z.strictObject({
  version: z.literal(1),
  preset: z.enum(CHART_PRESETS),
  templateRevision: z.literal(1),
  renderer: z.enum(["canvas", "svg"]).optional(),
  scaleMidpoint: z.number().finite().optional(),
  asset: ChartAssetSchema.optional(),
  overrides: AuthoredChartOptionsSchema.optional(),
});
export type ChartConfig = z.infer<typeof ChartConfigV1Schema>;
export const defaultChartConfig = (preset: ChartPreset = "automatic"): ChartConfig => ({
  version: 1,
  templateRevision: 1,
  preset,
});
