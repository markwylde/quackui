import { CONDITIONS_FOR } from "@quackui/report";
import {
  AGGREGATIONS,
  BlockSchema,
  CalculationSchema,
  DIMENSION_KINDS,
  DIVERGING_SCHEMES,
  DimensionSchema,
  FREE_MAX_H,
  FREE_MAX_Y,
  FREE_MIN,
  GRID_COLUMNS,
  GRID_MAX_H,
  GRID_MAX_Y,
  GRID_MIN,
  GRID_ROW,
  MAX_COLUMN_DECIMALS,
  MeasureSchema,
  PAGE_WIDTH,
  ReportDefinitionSchema,
  RULE_ICONS,
  SEQUENTIAL_SCHEMES,
  SNAP,
  TONES,
} from "@quackui/shared";
import { z } from "zod";

export const pendingResult = z.object({
  state: z.literal("pending"),
  operationId: z.uuid(),
});
export const openedDocument = z.union([
  z.object({ docId: z.string(), evicted: z.array(z.string()) }),
  pendingResult,
  z.object({ state: z.literal("cancelled") }),
]);
export const blockIdResult = z.object({ blockId: z.string() });
export const draftResult = z.object({
  def: ReportDefinitionSchema,
  name: z.string(),
  description: z.string(),
});
const fieldInfo = z.object({
  id: z.string(),
  label: z.string(),
  kind: z.enum(DIMENSION_KINDS),
});
export const fieldResults = z.array(
  z.discriminatedUnion("role", [
    fieldInfo.extend({
      role: z.literal("dimension"),
      // A calculation's item has no column.
      item: DimensionSchema.extend({ column: z.string() }),
      calculation: CalculationSchema.optional(),
    }),
    fieldInfo.extend({
      role: z.literal("measure"),
      item: MeasureSchema,
      base: MeasureSchema,
      kindKnown: z.boolean(),
      aggregations: z.array(z.enum(AGGREGATIONS)),
      aggregation: z.enum(AGGREGATIONS),
      dimension: DimensionSchema.optional(),
      calculation: CalculationSchema.optional(),
    }),
  ]),
);

export const layoutNotes = [
  `Free mode uses unscaled page pixels from the top left. Page width is ${PAGE_WIDTH}px. Minimum size is ${FREE_MIN.w} × ${FREE_MIN.h}px. Maximum y is ${FREE_MAX_Y}px and maximum height is ${FREE_MAX_H}px. Snap rounds to ${SNAP}px.`,
  `Grid mode uses zero-based columns and rows. The grid has ${GRID_COLUMNS} columns and ${GRID_ROW}px rows. Minimum size is ${GRID_MIN.w} × ${GRID_MIN.h} cells. Maximum y is ${GRID_MAX_Y} rows and maximum height is ${GRID_MAX_H} rows. Moving a block can compact neighboring blocks.`,
];
export const documentNotes = [
  "Use document.docId from reports.create or docId from workspace.open. An open document ID identifies a tab. reports.inspect takes the persisted report.id.",
];
export const periodNotes = [
  'Date dimensions take op "in_period" with one value: "today", "yesterday", "this:<unit>", "previous:<unit>", "todate:<unit>" (unit week, month, quarter or year), "last:<n>:<unit>" (n 1-1000, unit day, week, month, quarter or year) or "range:<YYYY-MM-DD>:<YYYY-MM-DD>". Weeks start on Monday; both end days are included.',
  "Periods resolve when queries run, in the report time zone (reports.setTimeZone), or the schedule's zone for scheduled runs. Results and runs state resolvedPeriods: field, period, timeZone, start and end.",
];
/** KPI blocks (kpi-tiles), for command help. */
export const kpiNotes = [
  'A KPI shows one measure: blocks.setFields with measure. blocks.setProperties sets target ({kind: "value", value} or {kind: "measure", field}), comparison ({field: a date dimension, period?: a relative period, against: "period" or "year"}) and better ("higher" or "lower"); null removes one.',
  "Without its own period, a comparison shifts the report's and block's in_period filters on its field; with none, the KPI shows no comparison. KPI highlight rules take no colour scale.",
];
export const fieldNotes = [
  "Use the id returned by reports.fields for filters, sorts, columns and chart zones. Use the blockId returned by an add command or def.blocks[].id from reports.inspectDraft for an existing block.",
];
/** Conditional formatting, for command help. */
export const formattingNotes = [
  `Conditions by value type: ${Object.entries(CONDITIONS_FOR)
    .map(([kind, ops]) => `${kind}: ${ops.join(", ")}`)
    .join(
      "; ",
    )}. between takes two values and is inclusive; is_empty and not_empty take none. Dates are "YYYY-MM-DD". Numbers may be decimal strings when a JSON number can't hold them exactly. Percent columns compare the underlying value: 10% is 0.1.`,
  `The first matching rule wins and overrides the colour scale. Tones: ${TONES.join(", ")}. apply is fill or text. A rule needs an icon (${RULE_ICONS.join(", ")}) or bold: true. Colours can't be chosen.`,
  `Scales work on numbers: ${SEQUENTIAL_SCHEMES.join(", ")} (sequential) or ${DIVERGING_SCHEMES.join(", ")} (diverging, around mid, 0 by default). min and max default to the lowest and highest returned value.`,
];
export const valueFormatNotes = [
  `Format kinds: number {decimals 0–${MAX_COLUMN_DECIMALS}, thousands}, percent {decimals} (0.25 shows 25%), currency {currency: ISO 4217 code such as "GBP", decimals}, compact {decimals} (1.2K, 3.4M), custom {pattern}, date {unit: day, month or year}. Date formats only change how dates read, never how rows group. A format that doesn't fit the field's values shows as automatic.`,
  'Custom patterns are an Excel subset that spreadsheets show alike: a number placeholder of # and 0 ending in 0 (#,##0), optional decimals starting with 0 (0.00, at most 6), grouping commas, trailing commas that divide by 1,000 (#,##0.0,,"M"), % once per section, and an optional negative section after ; ("0;(0)"). Literal text goes in double quotes; space and $ € £ ¥ ₹ + - ( ) / : may go bare.',
  "A field without a report format shows its model default (reports.fields gives it); null clears the report format. Count and Count distinct of a field don't inherit the default unless that is the measure's own aggregation.",
];
export const reportBlockResult = {
  description: "Updated block",
  schema: BlockSchema,
  relatedCommands: ["reports.fields", "reports.inspectDraft"],
  notes: fieldNotes,
};

/** The formula language, for calculation command help. */
export const formulaLanguageNotes = [
  'Language: numbers, "text", true, false, null, date("YYYY-MM-DD"); + - * /; = != < <= > >=; and, or, not; functions if, coalesce, nullif, is_null, abs, round, floor, ceil, concat, upper, lower, trim, length, substring, contains, replace, left, right, year, quarter, month, day, days_between, date_trunc("week"|"month"|"quarter"|"year", date), date_add(date, count, "day"|"week"|"month"|"quarter"|"year"), weekday (1 = Monday), iso_week, iso_year; sum, avg, min, max, count, count_distinct over row values; row([measure]) reads a measure\'s value on each row; in measures, running_total(value, [Along]), rank(value, [Within]?), percent_of_total(value, [Within]?), previous(value, [Along]) and year_ago(value, [Along]) compare rows of the block\'s result.',
  "Division by zero and non-finite results are empty. Formulas never become SQL.",
  'Dimension example (row by row): if([List price] >= 100, "Premium", "Standard").',
  "Measure example (after aggregation): [Margin] / [Net amount] * 100.",
];
