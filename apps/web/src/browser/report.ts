import { Analyzer, labelResolver, modelEnv, namedFields, toIds } from "@quackui/formula";
import {
  type Action,
  blockFields,
  blockLimitProblem,
  blockParts,
  blockQueries,
  calculationEdit,
  chartRoleFields,
  chartRoleSlots,
  conditionalOf,
  conditionalProblems,
  type DrillState,
  drillInto,
  drillThroughProblems,
  drillUp,
  dropChartRole,
  duplicateTabProblem,
  type FieldInfo,
  freeTabName,
  isCategoryChart,
  MAX_CHART_CATEGORIES,
  MAX_SECTIONS,
  type MeasureKinds,
  moveToIndex,
  nextId,
  type Part,
  type PartResults,
  removeChartSlot,
  reportFieldIndex,
  type Selections,
  type SelectionTerm,
  samePart,
  sectionOf,
  setColumn,
  setConditional,
  setDrillThrough,
  setFieldFormat,
  TAB_BLOCK_LIMIT_MESSAGE,
  TAB_LIMIT_MESSAGE,
  tabBlocks,
  tabNameProblem,
  tabSections,
  turnInto,
  withMeasureFormats,
} from "@quackui/report";
import {
  AuthoredChartOptionsSchema,
  type Block,
  BlockLayoutSchema,
  BlockSchema,
  type BlockType,
  CALC_LIMITS,
  type Calculation,
  CalculationSchema,
  CHART_PRESETS,
  CHART_ROLE_IDS,
  CHART_TEMPLATE_IDS,
  CHART_TEMPLATES,
  type ChartTemplateId,
  COLUMN_ALIGNS,
  ColorScaleSchema,
  ColumnFormatSchema,
  type Conditional,
  type DataBlock,
  DataBlockSchema,
  DrillThroughSchema,
  defaultChartConfig,
  FilterSchema,
  FilterValueSchema,
  type HighlightRule,
  HighlightRuleInputSchema,
  type ImageBlock,
  isDataBlock,
  isLegacyChartType,
  KPI_BETTER,
  type KpiBlock,
  KpiComparisonSchema,
  KpiTargetSchema,
  MAX_BLOCK_FIELDS,
  MAX_COLUMN_WIDTH,
  MAX_IMAGE_ALT,
  MAX_IMAGE_BYTES,
  MAX_REPORT_BLOCKS,
  MAX_REPORT_FILTERS,
  MAX_REPORT_TABS,
  MAX_RULES,
  MAX_TAB_BLOCKS,
  MAX_TEXT_LENGTH,
  MeasureFormatSchema,
  MIN_COLUMN_WIDTH,
  type ModelDefinition,
  newCalculationId,
  PageSizeSchema,
  QueryResultSchema,
  type ReportDefinition,
  ReportDetailSchema,
  ReportFilterSchema,
  ReportImageSchema,
  ReportLayoutSchema,
  ReportProblemSchema,
  type ReportTab,
  ReportTabSchema,
  type ResultValue,
  ResultValueSchema,
  type RunAnswers,
  RunAnswersSchema,
  SortSchema,
  TabSectionSchema,
  type TextBlock,
  TimeZoneSchema,
  ValueFormatSchema,
} from "@quackui/shared";
import type { QueryClient } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { z } from "zod";
import { aggregationChoices, applyAggregation } from "@/components/report/aggregation";
import type { Doc } from "@/components/report/canvas/history";
import type { useReportRefresh } from "@/components/report/refresh";
import { previewOptions, queryParts, readBlockPreview } from "@/components/report/results";
import { api } from "@/lib/api";
import { commandBinding, commandsFor } from "./binding";
import { available, CommandError, unavailable } from "./commands";
import { applyReportEdits, commandGeometry, reportEdits } from "./report-edits";
import {
  blockIdResult,
  documentNotes,
  draftResult,
  fieldNotes,
  fieldResults,
  formattingNotes,
  formulaLanguageNotes,
  kpiNotes,
  layoutNotes,
  pendingResult,
  periodNotes,
  reportBlockResult,
  valueFormatNotes,
} from "./report-help";
import { reportRenderingResult } from "./report-rendering";
import { getBrowserWorkspace } from "./workspace";

type TextContent = Pick<TextBlock, "markdown">;
type ImageContent = Pick<ImageBlock, "imageId" | "alt" | "decorative" | "fit">;
const editing = commandBinding<{
  docId: string;
  draft: Doc;
  revision: number;
  dirty: boolean;
  selection: unknown;
  problems: unknown[];
  fields: Map<string, FieldInfo>;
  model: ModelDefinition;
  kinds?: MeasureKinds;
  dispatch: (action: Action) => void;
  reportId: string;
  /** The tab shown, and switching to another. */
  tabId: string;
  selectTab: (id: string) => void;
  removeTab: (id: string) => unknown;
  insert: (
    type: BlockType,
    fields?: string[],
    keepSelection?: boolean,
    chart?: ChartTemplateId,
    tabId?: string,
    content?: Partial<TextContent & ImageContent>,
  ) => string | undefined;
  duplicate: (block: Block, keepSelection?: boolean, tabId?: string) => string | undefined;
  commit: (draft: Doc) => void;
  metadata: (patch: Partial<Pick<Doc, "name" | "description">>) => void;
  select: (id: string | null, part?: Part) => void;
  zoom: (zoom: "fit" | 1) => void;
  undo: () => void;
  redo: () => void;
  save: () => Promise<unknown>;
  discard: () => void;
} | null>();
const reportView = commandBinding<{
  docId: string;
  /** The report, so its queries are attributed to it. */
  reportId?: string;
  definition: ReportDefinition;
  tabId: string;
  selectTab: (id: string) => void;
  modelId: string;
  model: ModelDefinition;
  qc: QueryClient;
  refresh: ReturnType<typeof useReportRefresh>["run"];
  refreshView: ReturnType<typeof useReportRefresh>["view"];
  canRefresh: boolean;
  answers?: Partial<RunAnswers>;
  drills?: Record<string, DrillState | null>;
  inspectRendering?: (blockId: string, section?: number) => z.output<typeof reportRenderingResult>;
  setAnswers?: (answers: RunAnswers) => void;
  setDrill?: (blockId: string, drill: DrillState | null) => void;
  selections?: Selections;
  setSelection?: (blockId: string, terms: SelectionTerm[]) => void;
  zoom: (zoom: "fit" | 1) => void;
} | null>();
export const useReportEditorCommands = editing.useBinding;
export const useReportViewCommands = reportView.useBinding;

const define = commandsFor({ get: () => editing.get() ?? undefined }, undefined, {
  context: "A report open in Editing",
  open: 'Open a report in Editing: reports.create, or workspace.open with kind "report" and mode "edit".',
});
const view = commandsFor({ get: () => reportView.get() ?? undefined });
const refreshReport = commandsFor({ get: () => reportView.get() ?? undefined }, (context) =>
  context.canRefresh ? available : unavailable("no_ready_blocks", "No blocks are ready to refresh"),
);
const reading = commandsFor({ get: () => reportView.get() ?? undefined }, (context) =>
  context.setAnswers ? available : unavailable("context_unavailable", "Switch to Reading."),
);
type Editor = NonNullable<ReturnType<typeof editing.get>>;
const doc = z.strictObject({ docId: z.string().min(1) });
const block = doc.extend({ blockId: z.string().min(1) });
const tableField = block.extend({ fieldId: z.string().min(1) });
const tabParam = z
  .string()
  .min(1)
  .optional()
  .describe("The tab to add it to; the active tab when left out");
const fieldIds = z.array(z.string().min(1)).max(MAX_BLOCK_FIELDS);
const docId = "report:report-id";
const blockId = "b1";
const example = { docId, blockId };
const fieldExample = { ...example, fieldId: "field-id" };

function target(context: { docId: string }, id: string) {
  const workspace = getBrowserWorkspace();
  if (context.docId !== id || workspace?.ws.get().active !== id || workspace.route.type !== "doc")
    throw new CommandError("target_changed", "Activate the specified document first.");
}

function find(definition: ReportDefinition, blockId: string) {
  const value = definition.blocks.find((block) => block.id === blockId);
  if (!value) throw new CommandError("not_found", "Block is not in this report.");
  return value;
}

/** A block that shows data. Text and image blocks take no fields, filters or formatting. */
function findData(definition: ReportDefinition, blockId: string): DataBlock {
  const value = find(definition, blockId);
  if (!isDataBlock(value))
    throw new CommandError("invalid_input", "Text and image blocks show no data.");
  return value;
}

function findTab(definition: ReportDefinition, tabId: string): ReportTab {
  const value = definition.tabs.find((tab) => tab.id === tabId);
  if (!value) throw new CommandError("not_found", "Tab is not in this report.");
  return value;
}

/** Throws why the tab has no room for another block. */
function requireRoom(definition: ReportDefinition, tabId: string) {
  findTab(definition, tabId);
  const why = blockLimitProblem(definition, tabId);
  if (why) throw new CommandError("block_limit", why);
}

function validateFields(context: Editor, ids: string[]) {
  const missing = ids.filter((id) => !context.fields.has(id));
  if (missing.length)
    throw new CommandError("invalid_field", "Discover valid IDs with reports.fields.", {
      fields: missing,
    });
}

function apply(context: Editor, action: Action) {
  flushSync(() => context.dispatch(action));
  return editing.get()?.draft.def ?? context.draft.def;
}

function replace<B extends Block>(context: Editor, next: B) {
  if (isDataBlock(next)) validateFields(context, blockFields(next));
  return find(apply(context, { type: "block", id: next.id, block: next }), next.id);
}

define(
  "reports.inspectDraft",
  doc,
  "Inspect the report draft",
  {
    description: "Definition, revision, metadata, selection, problems and dirty state",
    schema: draftResult.extend({
      docId: z.string(),
      revision: z.number(),
      dirty: z.boolean(),
      problems: z.array(ReportProblemSchema),
      selection: z.object({ blockId: z.string(), part: z.unknown().optional() }).nullable(),
    }),
    relatedCommands: ["reports.create", "workspace.open", "reports.fields"],
    notes: documentNotes,
  },
  "Reads the live draft",
  { docId },
  (context, { docId }) => {
    target(context, docId);
    const { draft, revision, dirty, selection, problems } = context;
    return { docId, ...draft, revision, dirty, selection, problems };
  },
);
define(
  "reports.fields",
  doc,
  "List report fields",
  {
    description: "Fields and their stable IDs",
    schema: fieldResults,
    relatedCommands: ["reports.create", "workspace.open", "tables.add", "blocks.setFields"],
    notes: [...documentNotes, ...fieldNotes],
  },
  "Reads the report model",
  { docId },
  (context, { docId }) => {
    target(context, docId);
    return Array.from(context.fields.values());
  },
);
const calculationInput = z.strictObject({
  id: z
    .string()
    .regex(/^rc:[^~]+$/)
    .optional()
    .describe("An existing report calculation to replace; omit to create one"),
  label: z.string().trim().min(1).max(200),
  role: z.enum(["dimension", "measure"]),
  formula: z
    .string()
    .min(1)
    .max(CALC_LIMITS.formulaChars)
    .describe("Fields in brackets, by ID or label: [Net amount] / [Quantity]"),
  description: z.string().max(1000).optional(),
});
const calculationNotes = [
  ...formulaLanguageNotes,
  "Formulas name fields in brackets by ID or by label (labels are stored as IDs). Model calculations (mc:) are read-only here.",
  "Changes are one undoable edit. Deleting, or changing the role or result type of, a calculation in use is refused with its uses.",
];

function storedFormula(context: Editor, formula: string) {
  const fields = namedFields(context.model, context.draft.def.calculations ?? []);
  const ids = toIds(formula, fields);
  if (ids === null) throw new CommandError("invalid_formula", "This formula can't be read.");
  return ids;
}

define(
  "reports.checkFormula",
  doc.extend({
    formula: z.string().max(CALC_LIMITS.formulaChars),
    role: z.enum(["dimension", "measure"]),
  }),
  "Check a formula",
  {
    description: "The result type, or the problem and where it is",
    schema: z.union([
      z.object({ ok: z.literal(true), kind: z.enum(["text", "number", "date", "boolean"]) }),
      z.object({
        ok: z.literal(false),
        message: z.string(),
        start: z.number(),
        end: z.number(),
      }),
    ]),
    relatedCommands: ["reports.fields", "reports.setCalculation"],
    notes: calculationNotes,
  },
  "Reads the draft; changes nothing",
  { docId, formula: "[Net amount] / [Quantity]", role: "measure" },
  (context, { docId, formula, role }) => {
    target(context, docId);
    const extra = context.draft.def.calculations ?? [];
    const analyzer = new Analyzer(
      modelEnv(context.model, { extra }),
      labelResolver(namedFields(context.model, extra)),
    );
    const r = analyzer.check(formula, role);
    return r.ok
      ? { ok: true as const, kind: r.analysis.kind }
      : { ok: false as const, message: r.error.message, start: r.error.start, end: r.error.end };
  },
);
define(
  "reports.setCalculation",
  doc.extend({ calculation: calculationInput }),
  "Create or change a report calculation",
  {
    description: "The calculation as stored",
    schema: CalculationSchema,
    relatedCommands: ["reports.checkFormula", "reports.fields", "reports.deleteCalculation"],
    notes: calculationNotes,
  },
  "Makes one undoable draft edit",
  {
    docId,
    calculation: { label: "Margin %", role: "measure", formula: "[Margin] / [Net amount] * 100" },
  },
  (context, { docId, calculation: input }) => {
    target(context, docId);
    const existing = context.draft.def.calculations ?? [];
    if (input.id && !existing.some((c) => c.id === input.id))
      throw new CommandError("not_found", "Calculation is not in this report.");
    const taken = new Set([
      ...context.fields.keys(),
      ...existing.map((c) => c.id),
      ...context.model.tables.map((t) => t.id),
      ...context.model.joins.map((j) => j.id),
      ...context.model.hierarchies.map((h) => h.id),
    ]);
    const id = input.id ?? newCalculationId("rc:", input.label, taken);
    const next: Calculation = {
      id,
      label: input.label,
      role: input.role,
      formula: storedFormula(context, input.formula),
      ...(input.description ? { description: input.description } : {}),
    };
    const r = calculationEdit(context.draft.def, context.model, id, next, context.kinds);
    if (!r.ok) throw new CommandError("calculation_refused", r.message, { uses: r.uses });
    apply(context, { type: "calculations", calculations: r.calculations });
    return next;
  },
);
define(
  "reports.deleteCalculation",
  doc.extend({ calculationId: z.string().min(1) }),
  "Delete a report calculation",
  {
    description: "The deleted calculation's ID",
    schema: z.object({ calculationId: z.string() }),
    relatedCommands: ["reports.fields", "reports.setCalculation"],
    notes: calculationNotes,
  },
  "Makes one undoable draft edit; refused while the calculation is in use",
  { docId, calculationId: "rc:margin" },
  (context, { docId, calculationId }) => {
    target(context, docId);
    if (!(context.draft.def.calculations ?? []).some((c) => c.id === calculationId))
      throw new CommandError("not_found", "Calculation is not in this report.");
    const r = calculationEdit(context.draft.def, context.model, calculationId, null, context.kinds);
    if (!r.ok) throw new CommandError("calculation_refused", r.message, { uses: r.uses });
    apply(context, { type: "calculations", calculations: r.calculations });
    return { calculationId };
  },
);

define(
  "reports.applyEdits",
  doc.extend({ edits: reportEdits }),
  "Apply a group of report edits",
  {
    description: "IDs of committed new blocks that remain in the draft",
    schema: z.object({ addedBlockIds: z.array(z.string()) }),
    relatedCommands: ["reports.fields", "reports.inspectDraft", "reports.save", "reports.undo"],
    notes: [...documentNotes, ...fieldNotes, ...layoutNotes],
  },
  "Validates the final draft and applies the group as one undoable edit.",
  {
    docId,
    edits: [
      { type: "setMetadata", name: "Retail performance" },
      {
        type: "addBlock",
        block: {
          type: "chart",
          chart: "bar",
          title: "Sales by region",
          category: "region",
          measures: ["sales"],
        },
      },
    ],
  },
  (context, input) => {
    target(context, input.docId);
    const { draft, addedBlockIds } = applyReportEdits(
      context.draft,
      context.model,
      input.edits,
      context.kinds,
      context.tabId,
    );
    flushSync(() => context.commit(draft));
    return { addedBlockIds };
  },
);

define(
  "reports.setMetadata",
  doc.extend({
    name: z.string().max(200).optional(),
    description: z.string().max(2000).optional(),
  }),
  "Change report details",
  {
    description: "Draft metadata",
    schema: z.object({ name: z.string().optional(), description: z.string().optional() }),
  },
  "Makes one undoable draft edit",
  { docId, name: "Sales" },
  (context, { docId, ...patch }) => {
    target(context, docId);
    flushSync(() => context.metadata(patch));
    return patch;
  },
);
define(
  "reports.save",
  doc,
  "Save the active report",
  {
    description: "Saved report or current revision if unchanged",
    schema: z.union([
      ReportDetailSchema,
      z.object({ revision: z.number(), unchanged: z.literal(true) }),
    ]),
    relatedCommands: ["reports.inspectDraft", "operations.inspect", "decisions.answer"],
    notes: ["On stale_revision, error.details.operationId identifies the recovery choice."],
  },
  "Commits the current draft",
  { docId },
  (context, { docId }) => {
    target(context, docId);
    return context.save();
  },
);
for (const action of ["discard", "undo", "redo"] as const) {
  define(
    `reports.${action}`,
    doc,
    `${action} the current report draft`,
    { description: "Current draft", schema: draftResult },
    "Changes the active draft",
    { docId },
    (context, { docId }) => {
      target(context, docId);
      flushSync(context[action]);
      return editing.get()?.draft;
    },
  );
}
const fieldPart = z.string().min(1);
const part = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("column"), field: fieldPart }),
  z.object({ kind: z.literal("axis") }),
  z.object({ kind: z.literal("legend") }),
  z.object({ kind: z.literal("value"), field: fieldPart }),
  z.object({ kind: z.literal("row"), field: fieldPart }),
  z.object({ kind: z.literal("crossColumn"), field: fieldPart }),
  z.object({
    kind: z.literal("chartRole"),
    role: z.enum(CHART_ROLE_IDS),
    slot: z.string().optional(),
  }),
]);

define(
  "reports.select",
  doc.extend({ blockId: z.string().nullable(), part: part.optional() }),
  "Select a report block or the report",
  {
    description: "Selected block ID",
    schema: doc.extend({ blockId: z.string().nullable(), part: part.optional() }),
  },
  "Changes selection and Properties",
  { docId, blockId },
  (context, input) => {
    target(context, input.docId);
    const selected = input.blockId ? find(context.draft.def, input.blockId) : null;
    if (
      input.part &&
      (!selected ||
        !isDataBlock(selected) ||
        !blockParts(selected).some((candidate) => samePart(candidate, input.part)))
    )
      throw new CommandError("not_found", "The selected part is not in this block.");
    flushSync(() => context.select(input.blockId, input.part));
    return input;
  },
);

for (const [id, type] of [
  ["tables.add", "table"],
  ["charts.add", "chart"],
  ["crosstabs.add", "crosstab"],
  ["kpis.add", "kpi"],
] as const) {
  define(
    id,
    doc.extend({
      fieldIds: fieldIds.optional(),
      template: z.enum(CHART_TEMPLATE_IDS).optional(),
      tabId: tabParam,
    }),
    `Add a ${type === "kpi" ? "KPI" : type} to a report`,
    {
      description: "Committed block ID",
      schema: blockIdResult,
      notes: [...documentNotes, ...fieldNotes, ...(type === "kpi" ? kpiNotes : [])],
      relatedCommands: ["reports.fields", "reports.inspectDraft", "blocks.setGeometry"],
    },
    "Makes one undoable draft edit. Use reports.fields to discover table columns.",
    { docId, ...(type === "table" ? { fieldIds: ["region", "sales"] } : {}) },
    (context, { docId, fieldIds, template, tabId = context.tabId }) => {
      target(context, docId);
      if (template && type !== "chart")
        throw new CommandError("invalid_input", "A template is available for charts.");
      if (fieldIds?.length && type !== "table")
        throw new CommandError(
          "invalid_input",
          "Use blocks.setFields for chart, crosstab and KPI zones.",
        );
      validateFields(context, fieldIds ?? []);
      if (new Set(fieldIds ?? []).size !== fieldIds?.length && fieldIds)
        throw new CommandError("invalid_input", "Table columns must be distinct.");
      requireRoom(context.draft.def, tabId);
      let id: string | undefined;
      flushSync(() => {
        id = context.insert(type, fieldIds, true, template, tabId);
      });
      if (!id) throw new CommandError("block_limit", "The report has no room for another block.");
      return { blockId: find(editing.get()?.draft.def ?? context.draft.def, id).id };
    },
  );
}

const contentNotes = [
  ...documentNotes,
  `Text is Markdown of up to ${MAX_TEXT_LENGTH} characters: headings, **bold**, *italic*, \`code\`, lists and http, https or mailto links. HTML shows as text.`,
  "An image block shows an image uploaded to the same report (images.upload). Give it alt text, or mark it decorative; saving needs one of them.",
];
const imageProperties = z.strictObject({
  title: z.string().max(200).optional(),
  imageId: z.uuid().toLowerCase().nullable().optional(),
  alt: z.string().max(MAX_IMAGE_ALT).optional(),
  decorative: z.boolean().optional(),
  fit: z.enum(["contain", "cover"]).optional(),
});

function addContent(
  context: Editor,
  type: "text" | "image",
  tabId: string,
  content: Partial<TextContent & ImageContent>,
  title?: string,
) {
  requireRoom(context.draft.def, tabId);
  let id: string | undefined;
  flushSync(() => {
    id = context.insert(type, undefined, true, undefined, tabId, {
      ...content,
      ...(title ? { title } : {}),
    });
  });
  if (!id) throw new CommandError("block_limit", "The report has no room for another block.");
  return { blockId: id };
}

define(
  "texts.add",
  doc.extend({
    markdown: z.string().max(MAX_TEXT_LENGTH).default(""),
    title: z.string().max(200).optional(),
    tabId: tabParam,
  }),
  "Add a text block to a report",
  {
    description: "Committed block ID",
    schema: blockIdResult,
    notes: contentNotes,
    relatedCommands: ["texts.set", "images.add", "blocks.setGeometry", "tabs.add"],
  },
  "Makes one undoable draft edit",
  { docId, markdown: "# Sales\n\nWhat changed this month." },
  (context, { docId, markdown, title, tabId = context.tabId }) => {
    target(context, docId);
    return addContent(context, "text", tabId, { markdown }, title);
  },
);
define(
  "texts.set",
  block.extend({
    markdown: z.string().max(MAX_TEXT_LENGTH).optional(),
    title: z.string().max(200).optional(),
  }),
  "Change a text block",
  { ...reportBlockResult, notes: contentNotes },
  "Makes one undoable draft edit",
  { ...example, markdown: "Updated **note**" },
  (context, { docId, blockId, ...patch }) => {
    target(context, docId);
    const selected = find(context.draft.def, blockId);
    if (selected.type !== "text") throw new CommandError("invalid_input", "Select a text block.");
    return replace(context, { ...selected, ...patch });
  },
);
define(
  "images.upload",
  doc.extend({
    fileName: z.string().min(1).max(200).default("image"),
    base64: z
      .string()
      .min(1)
      .max(Math.ceil(MAX_IMAGE_BYTES / 3) * 4)
      .describe("The file's bytes as base64"),
  }),
  "Upload an image to a report",
  {
    description: "The stored image",
    schema: ReportImageSchema,
    notes: [
      ...contentNotes,
      "PNG, JPEG or WebP, at most 2 MiB and 4096 pixels per side. The file is stored as it is, with any EXIF metadata. An image no block uses is removed after a day.",
    ],
    relatedCommands: ["images.add", "images.set"],
  },
  "Stores the image in the report at once; use its id in an image block",
  { docId, base64: "iVBORw0KGgo=" },
  async (context, input) => {
    target(context, input.docId);
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = Uint8Array.from(atob(input.base64), (c) => c.charCodeAt(0));
    } catch {
      throw new CommandError("invalid_input", "base64 isn't valid base64.");
    }
    return api.uploadReportImage(context.reportId, new File([bytes], input.fileName));
  },
);
define(
  "images.add",
  doc.extend({ ...imageProperties.shape, tabId: tabParam }),
  "Add an image block to a report",
  {
    description: "Committed block ID",
    schema: blockIdResult,
    notes: contentNotes,
    relatedCommands: ["images.upload", "images.set", "blocks.setGeometry"],
  },
  "Makes one undoable draft edit",
  { docId, imageId: "7b0d1c2e-0000-4000-8000-000000000001", alt: "Company logo" },
  (context, { docId, tabId = context.tabId, title, ...content }) => {
    target(context, docId);
    return addContent(context, "image", tabId, content, title);
  },
);
define(
  "images.set",
  block.extend({ properties: imageProperties }),
  "Change an image block",
  { ...reportBlockResult, notes: contentNotes },
  "Makes one undoable draft edit",
  { ...example, properties: { alt: "Company logo", fit: "contain" } },
  (context, input) => {
    target(context, input.docId);
    const selected = find(context.draft.def, input.blockId);
    if (selected.type !== "image")
      throw new CommandError("invalid_input", "Select an image block.");
    return replace(context, { ...selected, ...input.properties });
  },
);

const tab = doc.extend({ tabId: z.string().min(1) });
const tabExample = { docId, tabId: "tab2" };
const tabsResult = {
  description: "The report's tabs in order",
  schema: z.array(ReportTabSchema),
  relatedCommands: ["tabs.select", "tabs.add", "blocks.moveToTab", "reports.inspectDraft"],
  notes: [
    ...documentNotes,
    `A report has 1 to ${MAX_REPORT_TABS} tabs of up to ${MAX_TAB_BLOCKS} blocks, ${MAX_REPORT_BLOCKS} in all. Names are unique ignoring case. Read tabs as def.tabs from reports.inspectDraft; each block's tabId says where it is.`,
  ],
};
/** Applies a tab edit, refusing it with `why` when it can't be made. */
function editTabs(context: Editor, action: Action, why: string | null) {
  if (why) throw new CommandError("invalid_tab", why);
  return apply(context, action).tabs;
}

view(
  "tabs.select",
  tab,
  "Show a report tab",
  { description: "The tab shown", schema: z.object({ tabId: z.string() }) },
  "Changes the tab in Reading or Editing, and in the page address",
  tabExample,
  (context, input) => {
    target(context, input.docId);
    findTab(context.definition, input.tabId);
    flushSync(() => context.selectTab(input.tabId));
    return { tabId: input.tabId };
  },
);
define(
  "tabs.add",
  doc.extend({
    name: z.string().optional().describe("Page 2, Page 3 … when left out"),
    index: z.number().int().nonnegative().optional(),
  }),
  "Add a tab to a report",
  {
    ...tabsResult,
    description: "The new tab's ID",
    schema: z.object({ tabId: z.string() }),
  },
  "Makes one undoable draft edit and shows the new tab",
  { docId, name: "Returns" },
  (context, input) => {
    target(context, input.docId);
    const { def } = context.draft;
    if (def.tabs.length >= MAX_REPORT_TABS) throw new CommandError("tab_limit", TAB_LIMIT_MESSAGE);
    const name = input.name ?? freeTabName(def);
    const id = nextId(
      "tab",
      def.tabs.map((t) => t.id),
    );
    editTabs(
      context,
      { type: "addTab", tab: { id, name: name.trim() }, index: input.index },
      tabNameProblem(def, name),
    );
    flushSync(() => (editing.get() ?? context).selectTab(id));
    return { tabId: id };
  },
);
define(
  "tabs.rename",
  tab.extend({ name: z.string() }),
  "Rename a report tab",
  tabsResult,
  "Makes one undoable draft edit",
  { ...tabExample, name: "Returns" },
  (context, input) => {
    target(context, input.docId);
    findTab(context.draft.def, input.tabId);
    return editTabs(
      context,
      { type: "renameTab", tabId: input.tabId, name: input.name },
      tabNameProblem(context.draft.def, input.name, input.tabId),
    );
  },
);
define(
  "tabs.move",
  tab.extend({ index: z.number().int().nonnegative() }),
  "Reorder a report tab",
  tabsResult,
  "Moves the tab to a zero-based position as one undoable edit",
  { ...tabExample, index: 0 },
  (context, input) => {
    target(context, input.docId);
    findTab(context.draft.def, input.tabId);
    return editTabs(
      context,
      { type: "moveTab", tabId: input.tabId, index: input.index },
      input.index < context.draft.def.tabs.length ? null : "The report has fewer tabs than that",
    );
  },
);
define(
  "tabs.duplicate",
  tab,
  "Duplicate a report tab",
  { ...tabsResult, description: "The copy's ID", schema: z.object({ tabId: z.string() }) },
  "Copies the tab with its blocks and section as one undoable edit",
  tabExample,
  (context, input) => {
    target(context, input.docId);
    const { def } = context.draft;
    findTab(def, input.tabId);
    const newId = nextId(
      "tab",
      def.tabs.map((t) => t.id),
    );
    editTabs(
      context,
      { type: "duplicateTab", tabId: input.tabId, newId },
      duplicateTabProblem(def, input.tabId),
    );
    return { tabId: newId };
  },
);
define(
  "tabs.remove",
  tab,
  "Delete a report tab",
  {
    description: "The deleted tab's ID, or a pending decision when it has blocks",
    schema: z.union([z.object({ tabId: z.string(), deleted: z.boolean() }), pendingResult]),
    relatedCommands: ["decisions.answer", "operations.inspect", "reports.undo"],
    notes: tabsResult.notes,
  },
  "Deletes the tab and its blocks as one undoable edit; asks first when it has blocks. The last tab stays.",
  tabExample,
  (context, input) => {
    target(context, input.docId);
    findTab(context.draft.def, input.tabId);
    if (context.draft.def.tabs.length === 1)
      throw new CommandError("invalid_tab", "A report keeps at least one tab.");
    return context.removeTab(input.tabId);
  },
);
define(
  "tabs.setSection",
  tab.extend({
    section: TabSectionSchema.nullable().describe("The dimension and order; null removes it"),
  }),
  "Section a report tab",
  {
    description: "The tab after the edit",
    schema: ReportTabSchema,
    relatedCommands: ["reports.fields", "reports.results"],
    notes: [
      ...fieldNotes,
      `A sectioned tab repeats its layout once per value of a dimension, with each data block filtered to it. At most ${MAX_SECTIONS} sections are shown.`,
    ],
  },
  "Makes one undoable draft edit",
  { ...tabExample, section: { field: "region", dir: "asc" } },
  (context, input) => {
    target(context, input.docId);
    findTab(context.draft.def, input.tabId);
    if (input.section) {
      validateFields(context, [input.section.field]);
      if (context.fields.get(input.section.field)?.role !== "dimension")
        throw new CommandError("invalid_field", "Section a tab by a dimension.");
    }
    const def = apply(context, {
      type: "section",
      tabId: input.tabId,
      section: input.section ?? undefined,
    });
    return findTab(def, input.tabId);
  },
);
define(
  "blocks.moveToTab",
  block.extend({ tabId: z.string().min(1), copy: z.boolean().default(false) }),
  "Move or copy a block to another tab",
  {
    description: "The moved block's ID, or the copy's",
    schema: blockIdResult,
    relatedCommands: ["tabs.add", "blocks.setGeometry"],
    notes: tabsResult.notes,
  },
  "Makes one undoable draft edit",
  { ...example, tabId: "tab2" },
  (context, input) => {
    target(context, input.docId);
    const { def } = context.draft;
    const selected = find(def, input.blockId);
    findTab(def, input.tabId);
    if (selected.tabId === input.tabId && !input.copy) return { blockId: selected.id };
    if (input.copy) {
      requireRoom(def, input.tabId);
      let id: string | undefined;
      flushSync(() => {
        id = context.duplicate(selected, true, input.tabId);
      });
      if (!id) throw new CommandError("block_limit", "The report has no room for another block.");
      return { blockId: id };
    }
    if (tabBlocks(def, input.tabId).length >= MAX_TAB_BLOCKS)
      throw new CommandError("block_limit", TAB_BLOCK_LIMIT_MESSAGE);
    apply(context, {
      type: "moveBlock",
      id: selected.id,
      tabId: input.tabId,
      layout: selected.layout,
    });
    return { blockId: selected.id };
  },
);

define(
  "blocks.duplicate",
  block,
  "Duplicate a block",
  {
    description: "New block ID",
    schema: blockIdResult,
    notes: [...documentNotes, ...fieldNotes],
    relatedCommands: ["reports.fields", "reports.inspectDraft", "blocks.setGeometry"],
  },
  "Copies a block in the live draft",
  example,
  (context, input) => {
    target(context, input.docId);
    const original = find(context.draft.def, input.blockId);
    requireRoom(context.draft.def, original.tabId);
    let id: string | undefined;
    flushSync(() => {
      id = context.duplicate(original, true);
    });
    if (!id) throw new CommandError("block_limit", "The report has no room for another block.");
    return { blockId: find(editing.get()?.draft.def ?? context.draft.def, id).id };
  },
);
define(
  "blocks.remove",
  block,
  "Remove a block",
  {
    description: "Removed block ID",
    schema: blockIdResult,
    notes: [...documentNotes, ...fieldNotes],
    relatedCommands: ["reports.fields", "reports.inspectDraft", "blocks.setGeometry"],
  },
  "Removes the block and clears its selection if needed",
  example,
  (context, input) => {
    target(context, input.docId);
    find(context.draft.def, input.blockId);
    apply(context, { type: "remove", id: input.blockId });
    return { blockId: input.blockId };
  },
);
define(
  "blocks.convert",
  block.extend({ type: z.enum(["table", "crosstab", ...CHART_TEMPLATE_IDS]) }),
  "Convert a block",
  {
    ...reportBlockResult,
    description: "Converted block and dropped fields",
    schema: z.object({ block: BlockSchema, dropped: z.array(z.string()) }),
  },
  "Changes block type while keeping compatible fields",
  { ...example, type: "column" },
  (context, input) => {
    target(context, input.docId);
    const original = findData(context.draft.def, input.blockId);
    if (original.type === "kpi")
      throw new CommandError("invalid_input", "A KPI can't be turned into another block type.");
    const to =
      input.type === "table" || input.type === "crosstab"
        ? ({ type: input.type } as const)
        : ({ type: "chart", chart: input.type } as const);
    const changed = turnInto(
      original,
      to,
      context.fields,
      (id) => context.fields.get(id)?.label ?? id,
    );
    replace(context, changed.block);
    return changed;
  },
);

const slots = z.strictObject({
  columns: fieldIds.optional(),
  rows: fieldIds.optional(),
  measures: fieldIds.optional(),
  category: z.string().nullable().optional(),
  series: z.string().nullable().optional(),
  measure: z.string().nullable().optional().describe("A KPI's one measure"),
  bindings: z.partialRecord(z.enum(CHART_ROLE_IDS), fieldIds).optional(),
});
define(
  "blocks.setFields",
  block.extend({ fields: slots }),
  "Set the fields of a block",
  reportBlockResult,
  "Replaces the named zones in their supplied order",
  { ...example, fields: { columns: ["region", "sales"] } },
  (context, input) => {
    target(context, input.docId);
    const original = findData(context.draft.def, input.blockId);
    const { columns, bindings, ...fields } = input.fields;
    if (original.type === "chart" && !isLegacyChartType(original.chart)) {
      if (!bindings || Object.keys(input.fields).length !== 1)
        throw new CommandError(
          "invalid_input",
          "Use bindings to update the named roles of this chart.",
        );
      const changes = CHART_ROLE_IDS.flatMap((role) => {
        const ids = bindings[role];
        if (!ids) return [];
        const definition = CHART_TEMPLATES[original.chart].roles.find((entry) => entry.id === role);
        if (!definition) throw new CommandError("invalid_input", `This chart has no ${role} role.`);
        if (ids.length > definition.max)
          throw new CommandError(
            "invalid_input",
            `${definition.label} accepts up to ${definition.max} fields.`,
          );
        if (new Set(ids).size !== ids.length)
          throw new CommandError("invalid_input", "A field is repeated in a role.");
        validateFields(context, ids);
        return [{ role, ids, prior: chartRoleSlots(original, role) }];
      });
      let next = original;
      for (const { role, ids, prior } of changes) {
        for (const slot of prior) {
          if (!ids.includes(slot.field))
            next = removeChartSlot(
              next,
              role,
              slot.id,
              context.fields.get(slot.field)?.role === "measure",
            );
        }
      }
      for (const { role, ids, prior } of changes) {
        for (const [index, id] of ids.entries()) {
          if (chartRoleSlots(next, role).some((slot) => slot.field === id)) continue;
          const info = context.fields.get(id);
          if (!info) throw new CommandError("invalid_field", `Unknown field ${id}.`);
          const assigned = dropChartRole(next, role, { id, role: info.role }, context.fields);
          if (!assigned.ok) throw new CommandError("invalid_field", assigned.message);
          next = assigned.block;
          const old = prior[index];
          const inUse =
            old &&
            Object.values(next.bindings ?? {})
              .flat()
              .some((entry) => entry.id === old.id);
          if (old && !inUse) {
            const set = chartRoleSlots(next, role).map((slot) =>
              slot.id === assigned.slot.id ? { ...slot, id: old.id } : slot,
            );
            next = { ...next, bindings: { ...next.bindings, [role]: set } };
          }
        }
        const byField = new Map(chartRoleSlots(next, role).map((slot) => [slot.field, slot]));
        next = {
          ...next,
          bindings: {
            ...next.bindings,
            [role]: ids.flatMap((id) => {
              const slot = byField.get(id);
              return slot ? [slot] : [];
            }),
          },
        };
      }
      return replace(context, next);
    }
    const allowed =
      original.type === "table"
        ? ["columns"]
        : original.type === "chart"
          ? ["category", "series", "measures"]
          : original.type === "kpi"
            ? ["measure"]
            : ["rows", "columns", "measures"];
    if (Object.keys(input.fields).some((key) => !allowed.includes(key)))
      throw new CommandError("invalid_input", "These field zones are unavailable on the block.");
    // A new KPI measure doesn't keep the old one's format and rules, as on the canvas.
    const { format: _f, conditional: _c, ...kpiRest } = original as KpiBlock;
    const base =
      original.type === "kpi" && "measure" in fields && fields.measure !== original.measure
        ? kpiRest
        : original;
    const next = DataBlockSchema.parse({
      ...base,
      ...fields,
      ...(columns
        ? {
            columns:
              original.type === "table"
                ? columns.map(
                    (field) =>
                      original.columns.find((column) => column.field === field) ?? { field },
                  )
                : columns,
          }
        : {}),
    });
    const ids = blockFields(next);
    validateFields(context, ids);
    if (new Set(ids).size !== ids.length)
      throw new CommandError("invalid_input", "A field is repeated.");
    const measureIds =
      next.type === "table"
        ? []
        : next.type === "kpi"
          ? next.measure
            ? [next.measure]
            : []
          : next.measures;
    for (const id of measureIds) {
      if (context.fields.get(id)?.role !== "measure")
        throw new CommandError("invalid_field", "Use measure IDs in the measures zone.");
    }
    // Formatting goes with the measures that left.
    return replace(
      context,
      next.type === "crosstab" ? withMeasureFormats(next, next.measureFormats) : next,
    );
  },
);
define(
  "charts.setOptions",
  block.extend({
    overrides: AuthoredChartOptionsSchema.nullish(),
    preset: z.enum(CHART_PRESETS).optional(),
    renderer: z.enum(["canvas", "svg"]).optional(),
    scaleMidpoint: z.number().finite().nullish(),
  }),
  "Set chart appearance and option overrides",
  reportBlockResult,
  "Updates chart appearance in one undoable edit. Pass a null overrides value to reset authored options.",
  { ...example, preset: "harbour" },
  async (context, input) => {
    target(context, input.docId);
    const original = findData(context.draft.def, input.blockId);
    if (original.type !== "chart" || original.unavailableChart)
      throw new CommandError("invalid_input", "Select an editable chart.");
    const config = original.chartConfig ?? defaultChartConfig("legacy");
    const next = {
      ...original,
      chartConfig: {
        ...config,
        ...(input.preset ? { preset: input.preset } : {}),
        ...(input.renderer
          ? { renderer: input.renderer === "canvas" ? undefined : input.renderer }
          : {}),
        ...(input.scaleMidpoint !== undefined
          ? { scaleMidpoint: input.scaleMidpoint ?? undefined }
          : {}),
        ...(input.overrides !== undefined ? { overrides: input.overrides ?? undefined } : {}),
      },
    };
    const { validateChartOptionsForWrite } = await import("@quackui/report/chart-option-write");
    const issue = validateChartOptionsForWrite(next, (id) => context.fields.get(id)?.label)[0];
    if (issue) throw new CommandError("invalid_input", `${issue.path} — ${issue.message}`);
    const current = editing.get();
    if (current?.docId !== input.docId || find(current.draft.def, input.blockId) !== original)
      throw new CommandError("superseded", "The report changed while validating chart options.");
    return replace(current, next);
  },
);
define(
  "blocks.setAggregation",
  tableField.extend({ aggregation: z.string() }),
  "Change a field aggregation",
  reportBlockResult,
  "Applies a supported aggregation in place",
  { ...fieldExample, aggregation: "sum" },
  (context, input) => {
    target(context, input.docId);
    const selected = findData(context.draft.def, input.blockId);
    const choice = aggregationChoices(selected, input.fieldId, context.fields, context.model).find(
      (option) => option.key === input.aggregation,
    );
    if (!choice || choice.disabled)
      throw new CommandError("invalid_input", choice?.disabled ?? "Aggregation is unavailable.");
    const next = applyAggregation(selected, input.fieldId, choice);
    return next ? replace(context, next) : selected;
  },
);
define(
  "blocks.setFieldFormat",
  tableField.extend({ format: ValueFormatSchema.nullable() }),
  "Set how a field's values read",
  {
    ...reportBlockResult,
    notes: valueFormatNotes,
    relatedCommands: ["reports.fields", "reports.inspectDraft", "columns.setProperties"],
  },
  "Sets a table column's, crosstab field's or chart field's format; null restores Automatic (the model default)",
  { ...fieldExample, format: { kind: "currency", currency: "EUR", decimals: 0 } },
  (context, input) => {
    target(context, input.docId);
    const selected = findData(context.draft.def, input.blockId);
    if (!blockFields(selected).includes(input.fieldId))
      throw new CommandError("not_found", "The field is not in this block.");
    return replace(context, setFieldFormat(selected, input.fieldId, input.format ?? undefined));
  },
);
define(
  "blocks.setProperties",
  block.extend({
    properties: z.strictObject({
      title: z.string().max(200).optional(),
      limit: z
        .number()
        .int()
        .positive()
        .max(10000)
        .optional()
        .describe(
          "Tables and crosstabs: max rows. Category charts: max categories (1–100), the rest drawn as Other. Other charts have none",
        ),
      pageSize: PageSizeSchema.optional(),
      totals: z
        .strictObject({ rows: z.boolean(), columns: z.boolean(), grand: z.boolean() })
        .optional(),
      fixedHeaders: z.boolean().optional(),
      crossFilter: z
        .boolean()
        .optional()
        .describe("Clicks on values in Reading filter the tab's other blocks (not KPIs)"),
      ignoreCrossFilters: z
        .boolean()
        .optional()
        .describe("The block is not filtered by selections in other blocks"),
      filters: z.array(FilterSchema).optional(),
      target: KpiTargetSchema.nullable()
        .optional()
        .describe("KPI: a number or a measure; null removes it"),
      comparison: KpiComparisonSchema.nullable()
        .optional()
        .describe(
          'KPI: { field, period?, against: "period" | "year" }; every period filter on field is shifted back. null removes it',
        ),
      better: z
        .enum(KPI_BETTER)
        .nullable()
        .optional()
        .describe("KPI: which way is good; null is higher"),
    }),
  }),
  "Configure block properties",
  { ...reportBlockResult, notes: [...fieldNotes, ...kpiNotes] },
  'Updates title, max rows (max categories on a category chart), rows per page (a number or "all"), totals, fixed headers, cross-filter settings, filters, or a KPI\'s target, comparison and better direction',
  { ...example, properties: { title: "Sales by region" } },
  (context, input) => {
    target(context, input.docId);
    const original = findData(context.draft.def, input.blockId);
    const kpiKeys = ["target", "comparison", "better"] as const;
    if (original.type !== "kpi" && kpiKeys.some((k) => input.properties[k] !== undefined))
      throw new CommandError("invalid_input", "Target, comparison and better are KPI settings.");
    if (original.type === "kpi" && input.properties.crossFilter)
      throw new CommandError("invalid_input", "A KPI has no values to click.");
    const limit = input.properties.limit;
    if (limit !== undefined && original.type === "chart") {
      // The same rules as Properties: only a category chart without a split has Max categories.
      if (!isCategoryChart(original) || chartRoleFields(original, "split").length)
        throw new CommandError("invalid_input", "This chart has no max rows.");
      if (limit > MAX_CHART_CATEGORIES)
        throw new CommandError(
          "invalid_input",
          `A chart shows at most ${MAX_CHART_CATEGORIES} categories; the rest are combined into Other.`,
        );
    }
    const merged: Record<string, unknown> = { ...original, ...input.properties };
    for (const k of kpiKeys) if (merged[k] === null) delete merged[k];
    for (const k of ["crossFilter", "ignoreCrossFilters"] as const)
      if (merged[k] === false) delete merged[k];
    const next = DataBlockSchema.parse(merged);
    if (next.type === "kpi") {
      const targetField = next.target?.kind === "measure" ? next.target.field : undefined;
      validateFields(
        context,
        [targetField, next.comparison?.field].filter((f) => f !== undefined),
      );
      if (targetField && context.fields.get(targetField)?.role !== "measure")
        throw new CommandError("invalid_input", "A KPI target is a number or a measure.");
      const date = next.comparison && context.fields.get(next.comparison.field);
      if (date && (date.role !== "dimension" || date.kind !== "date"))
        throw new CommandError("invalid_input", "A KPI compares on a date dimension.");
    }
    return replace(context, next);
  },
);
const drillThroughNotes = [
  "Show rows: { columns: field ids (dimensions, and measures with a value on each row; no row counts, aggregation suffixes or calculations), limit?: max rows, default 500 }. A click lists the rows of the table behind the clicked measure, filtered to the value's context; columns that table can't reach are left out and named.",
  "Open report: { report: report id } of another report on the same model; it opens filtered to the clicked context, skipping fields it doesn't have.",
  "Drill-through works in Reading only; the block needs a measure.",
];
define(
  "blocks.drillThrough.get",
  block,
  "Read a block's drill-through",
  {
    description: "The setting, or null when clicks don't drill through",
    schema: z.object({ drillThrough: DrillThroughSchema.nullable() }),
    relatedCommands: ["blocks.drillThrough.set", "blocks.drillThrough.clear"],
    notes: drillThroughNotes,
  },
  "Reads what clicking a value of the block opens",
  example,
  (context, input) => {
    target(context, input.docId);
    return { drillThrough: findData(context.draft.def, input.blockId).drillThrough ?? null };
  },
);
define(
  "blocks.drillThrough.set",
  block.extend({ drillThrough: DrillThroughSchema }),
  "Set a block's drill-through",
  {
    ...reportBlockResult,
    relatedCommands: ["blocks.drillThrough.get", "blocks.drillThrough.clear", "reports.fields"],
    notes: drillThroughNotes,
  },
  "Makes clicking a value show the rows behind it, or open another report",
  { ...example, drillThrough: { columns: ["order-field-id", "sales-field-id"] } },
  (context, input) => {
    target(context, input.docId);
    const original = findData(context.draft.def, input.blockId);
    const dt = input.drillThrough;
    if ("report" in dt && dt.report === context.reportId)
      throw new CommandError("invalid_input", "Drill-through can't open its own report.");
    const next = setDrillThrough(original, dt);
    if ("columns" in dt) {
      validateFields(context, dt.columns);
      const problem = drillThroughProblems(next, context.fields)[0];
      if (problem) throw new CommandError("invalid_input", problem.message);
    }
    return replace(context, next);
  },
);
define(
  "blocks.drillThrough.clear",
  block,
  "Turn a block's drill-through off",
  {
    ...reportBlockResult,
    relatedCommands: ["blocks.drillThrough.get", "blocks.drillThrough.set"],
  },
  "Clicking a value no longer opens rows or a report",
  example,
  (context, input) => {
    target(context, input.docId);
    return replace(context, setDrillThrough(findData(context.draft.def, input.blockId), undefined));
  },
);
define(
  "blocks.setSort",
  block.extend({ sort: z.array(SortSchema).max(MAX_BLOCK_FIELDS) }),
  "Set block sorting",
  reportBlockResult,
  "Replaces the sort keys",
  { ...example, sort: [{ field: "sales", dir: "desc" }] },
  (context, input) => {
    target(context, input.docId);
    validateFields(
      context,
      input.sort.map(({ field }) => field),
    );
    return replace(context, { ...findData(context.draft.def, input.blockId), sort: input.sort });
  },
);
define(
  "blocks.setGeometry",
  block.extend({ geometry: BlockLayoutSchema }),
  "Move or resize a block",
  {
    description: "Committed geometry",
    schema: BlockLayoutSchema,
    notes: [...fieldNotes, ...layoutNotes],
    relatedCommands: ["reports.inspectDraft", "reports.setLayout", "reports.inspectRendering"],
  },
  "Applies grid cells or logical page pixels from the page origin. The report layout clamps bounds and compacts the grid.",
  { ...example, geometry: { x: 0, y: 0, w: 4, h: 3 } },
  (context, input) => {
    target(context, input.docId);
    find(context.draft.def, input.blockId);
    const rect = commandGeometry(context.draft.def, input.geometry);
    return find(apply(context, { type: "layout", id: input.blockId, rect }), input.blockId).layout;
  },
);
define(
  "blocks.setOrder",
  block.extend({ place: z.enum(["front", "back"]) }),
  "Set block stacking",
  { description: "Block IDs in stacking order", schema: z.array(z.string()) },
  "Moves a block to the front or back",
  { ...example, place: "front" },
  (context, input) => {
    target(context, input.docId);
    find(context.draft.def, input.blockId);
    return apply(context, { type: input.place, id: input.blockId }).blocks.map(({ id }) => id);
  },
);
define(
  "reports.setLayout",
  doc.extend({ mode: z.enum(["free", "grid"]).optional(), snap: z.boolean().optional() }),
  "Set report layout",
  {
    description: "Committed layout",
    schema: ReportLayoutSchema,
    notes: layoutNotes,
    relatedCommands: ["blocks.setGeometry"],
  },
  "Changes layout mode and snapping",
  { docId, mode: "grid" },
  (context, { docId, ...patch }) => {
    target(context, docId);
    return apply(context, { type: "reportLayout", ...patch }).layout;
  },
);

function column(context: Editor, input: z.output<typeof tableField>) {
  target(context, input.docId);
  const selected = find(context.draft.def, input.blockId);
  if (selected.type !== "table" || !selected.columns.some(({ field }) => field === input.fieldId))
    throw new CommandError("not_found", "Column is not in this table.");
  return selected;
}
define(
  "columns.setProperties",
  tableField.extend({
    properties: z.strictObject({
      label: z.string().max(200).optional(),
      width: z.number().int().min(MIN_COLUMN_WIDTH).max(MAX_COLUMN_WIDTH).nullable().optional(),
      format: ColumnFormatSchema.nullable().optional(),
      align: z.enum(COLUMN_ALIGNS).nullable().optional(),
    }),
  }),
  "Format a table column",
  reportBlockResult,
  "Sets header, alignment, format or logical pixel width. Null restores the default.",
  { ...fieldExample, properties: { width: 180 } },
  (context, input) => {
    const patch = Object.fromEntries(
      Object.entries(input.properties).map(([key, value]) => [key, value ?? undefined]),
    );
    return replace(context, setColumn(column(context, input), input.fieldId, patch));
  },
);
define(
  "columns.reorder",
  tableField.extend({ index: z.number().int().nonnegative() }),
  "Move a table column",
  reportBlockResult,
  "Moves the named column to a zero-based index",
  { ...fieldExample, index: 0 },
  (context, input) =>
    replace(context, moveToIndex(column(context, input), "columns", input.fieldId, input.index)),
);

const formatted = {
  description: "The field's formatting after the edit; null when it has none",
  schema: MeasureFormatSchema.nullable(),
  relatedCommands: [
    "reports.fields",
    "formatting.inspect",
    "formatting.setRules",
    "formatting.setScale",
    "reports.inspectRendering",
  ],
  notes: formattingNotes,
};

/** A block and one of its fields that can have formatting. */
function formattable(context: Editor, input: z.output<typeof tableField>) {
  target(context, input.docId);
  const selected = findData(context.draft.def, input.blockId);
  const shown =
    selected.type === "table"
      ? selected.columns.some(({ field }) => field === input.fieldId)
      : selected.type === "kpi"
        ? selected.measure === input.fieldId
        : selected.type === "crosstab" && selected.measures.includes(input.fieldId);
  if (!shown)
    throw new CommandError(
      "not_found",
      "Name a table column, a crosstab measure or a KPI's measure of this block.",
    );
  return { selected, current: conditionalOf(selected, input.fieldId) ?? { rules: [] } };
}

/** Applies a field's formatting with the editor's validation. */
function format(
  context: Editor,
  input: z.output<typeof tableField>,
  next: Conditional | undefined,
) {
  const { selected } = formattable(context, input);
  const updated = setConditional(selected, input.fieldId, next);
  const problems = conditionalProblems(updated, context.fields).filter(
    (p) => p.itemId === input.fieldId,
  );
  if (problems.length)
    throw new CommandError("invalid_report", problems[0]?.message ?? "Invalid formatting.", {
      problems: problems.map((p) => ({ ...p, blockId: input.blockId })),
    });
  if (updated !== selected) replace(context, updated);
  const now = editing.get()?.draft.def ?? context.draft.def;
  return conditionalOf(findData(now, input.blockId), input.fieldId) ?? null;
}

define(
  "formatting.inspect",
  tableField,
  "Read a field's highlight rules and colour scale",
  { ...formatted, description: "The field's formatting; null when it has none" },
  "Reads the live draft",
  fieldExample,
  (context, input) => {
    const { selected } = formattable(context, input);
    return conditionalOf(selected, input.fieldId) ?? null;
  },
);
define(
  "formatting.setRules",
  tableField.extend({
    rules: z
      .array(HighlightRuleInputSchema)
      .max(MAX_RULES)
      .describe("Rules in order; leave out a rule's id to have one made"),
    includeTotals: z.boolean().optional().describe("Crosstab measures: apply rules to totals"),
  }),
  "Set a field's highlight rules",
  formatted,
  "Replaces the rules, in order, as one undoable edit",
  {
    ...fieldExample,
    rules: [
      {
        op: "lt",
        values: [0],
        tone: "negative",
        apply: "fill",
        bold: false,
        icon: "down",
        note: "Loss",
      },
    ],
  },
  (context, input) => {
    const { selected, current } = formattable(context, input);
    if (input.includeTotals !== undefined && selected.type !== "crosstab")
      throw new CommandError("invalid_input", "Only crosstab measures have totals.");
    const taken = input.rules.flatMap((r) => r.id ?? []);
    if (new Set(taken).size !== taken.length)
      throw new CommandError("invalid_input", "Two rules share an id.");
    const rules = input.rules.map(({ id: given, ...rule }): HighlightRule => {
      const id = given ?? nextId("r", taken);
      if (!given) taken.push(id);
      return { id, ...rule };
    });
    const { includeTotals: before, ...rest } = current;
    const totals = input.includeTotals ?? before;
    return format(context, input, { ...rest, rules, ...(totals ? { includeTotals: true } : {}) });
  },
);
define(
  "formatting.reorderRules",
  tableField.extend({ ruleIds: z.array(z.string()).max(MAX_RULES) }),
  "Reorder a field's highlight rules",
  formatted,
  "Puts the rules in the given order; name every rule once",
  { ...fieldExample, ruleIds: ["r2", "r1"] },
  (context, input) => {
    const { current } = formattable(context, input);
    const byId = new Map(current.rules.map((r) => [r.id, r]));
    const rules = input.ruleIds.flatMap((id) => byId.get(id) ?? []);
    if (
      rules.length !== current.rules.length ||
      input.ruleIds.length !== rules.length ||
      new Set(input.ruleIds).size !== rules.length
    )
      throw new CommandError("invalid_input", "Name every rule of the field once.", {
        ruleIds: current.rules.map((r) => r.id),
      });
    return format(context, input, { ...current, rules });
  },
);
define(
  "formatting.setScale",
  tableField.extend({ scale: ColorScaleSchema.nullable() }),
  "Set or clear a field's colour scale",
  formatted,
  "Replaces the colour scale as one undoable edit; null removes it",
  { ...fieldExample, scale: { scheme: "red-green" } },
  (context, input) => {
    const { selected, current } = formattable(context, input);
    if (selected.type === "kpi" && input.scale)
      throw new CommandError("invalid_input", "A KPI's one value has no colour scale.");
    const { scale: _old, ...rest } = current;
    return format(context, input, input.scale ? { ...rest, scale: input.scale } : rest);
  },
);
define(
  "formatting.clear",
  tableField,
  "Clear a field's highlight rules and colour scale",
  formatted,
  "Removes all of the field's formatting as one undoable edit",
  fieldExample,
  (context, input) => format(context, input, undefined),
);

for (const [id, prompts] of [
  ["reports.setFilters", false],
  ["reports.setPrompts", true],
] as const) {
  define(
    id,
    doc.extend({ filters: z.array(ReportFilterSchema).max(MAX_REPORT_FILTERS) }),
    prompts ? "Set report prompts" : "Set report filters",
    {
      description: "Committed filters",
      schema: z.array(ReportFilterSchema),
      notes: [...fieldNotes, ...periodNotes],
    },
    "Replaces filters of the selected kind",
    { docId, filters: [] },
    (context, input) => {
      target(context, input.docId);
      if (input.filters.some((filter) => !!filter.prompt !== prompts))
        throw new CommandError(
          "invalid_input",
          prompts ? "All entries must include prompt settings." : "Supply fixed filters.",
        );
      const filters = [
        ...context.draft.def.filters.filter((filter) => !!filter.prompt !== prompts),
        ...input.filters,
      ];
      validateFields(
        context,
        filters.map(({ field }) => field),
      );
      if (
        filters.length > MAX_REPORT_FILTERS ||
        new Set(filters.map(({ id }) => id)).size !== filters.length
      )
        throw new CommandError("invalid_input", "Filters exceed the limit or repeat an ID.");
      return apply(context, { type: "filters", filters }).filters;
    },
  );
}
define(
  "reports.setTimeZone",
  doc.extend({ timeZone: TimeZoneSchema.nullable() }),
  "Set the report time zone",
  {
    description: "The report time zone; null means UTC",
    schema: z.object({ timeZone: z.string().nullable() }),
    notes: [
      ...periodNotes,
      "Read the current zone as def.timeZone from reports.inspectDraft; absent means UTC.",
    ],
  },
  "Changes which date is today for period filters, for every viewer",
  { docId, timeZone: "Europe/London" },
  (context, input) => {
    target(context, input.docId);
    const def = apply(context, { type: "timeZone", timeZone: input.timeZone ?? undefined });
    return { timeZone: def.timeZone ?? null };
  },
);
view(
  "reports.setZoom",
  doc.extend({ zoom: z.enum(["fit", "actual"]) }),
  "Zoom the report",
  { description: "Zoom setting", schema: z.object({ zoom: z.enum(["fit", "actual"]) }) },
  "Changes the displayed zoom",
  { docId, zoom: "fit" },
  (context, input) => {
    target(context, input.docId);
    flushSync(() => context.zoom(input.zoom === "fit" ? "fit" : 1));
    return { zoom: input.zoom };
  },
);
reading(
  "reports.setAnswers",
  doc.extend({ answers: RunAnswersSchema }),
  "Answer report prompts",
  { description: "Applied answers", schema: RunAnswersSchema, notes: periodNotes },
  "Changes Reading parameters",
  { docId, answers: {} },
  (context, input) => {
    target(context, input.docId);
    if (!context.setAnswers) throw new CommandError("context_unavailable", "Switch to Reading.");
    flushSync(() => context.setAnswers?.(input.answers));
    return input.answers;
  },
);
reading(
  "reports.drill",
  block.extend({
    fieldId: z.string().optional(),
    value: FilterValueSchema.optional(),
    row: z.record(z.string(), FilterValueSchema.nullable()).default({}),
    depth: z.number().int().nonnegative().optional(),
  }),
  "Drill into a value or up to an ancestor",
  {
    description: "Current drill state",
    schema: z
      .object({
        hierarchyId: z.string(),
        field: z.string(),
        startIndex: z.number(),
        steps: z.array(
          z.object({
            value: FilterValueSchema.nullable(),
            filters: z.array(z.object({ field: z.string(), value: FilterValueSchema })),
          }),
        ),
      })
      .nullable(),
  },
  "Changes the visible hierarchy context",
  { ...example, fieldId: "region", value: "West" },
  (context, input) => {
    target(context, input.docId);
    if (!context.setDrill) throw new CommandError("context_unavailable", "Switch to Reading.");
    const current = context.drills?.[input.blockId] ?? null;
    const original = findData(context.definition, input.blockId);
    if (input.fieldId && input.fieldId === sectionOf(context.definition, original)?.field)
      throw new CommandError(
        "invalid_input",
        "This field sections the tab, so it can't be drilled.",
      );
    const queries = blockQueries(original, context.definition, context.model, {
      answers: context.answers,
      drill: current,
    });
    const next =
      input.depth !== undefined
        ? current && drillUp(current, input.depth)
        : input.fieldId && input.value !== undefined
          ? drillInto(
              current,
              queries.kind === "ready" ? queries.block : original,
              input.fieldId,
              input.value,
              input.row,
              context.model,
            )
          : current;
    flushSync(() => context.setDrill?.(input.blockId, next));
    return next;
  },
);
reading(
  "reports.crossFilter",
  block.extend({
    values: z
      .array(z.strictObject({ field: z.string().min(1), value: FilterValueSchema }))
      .max(MAX_BLOCK_FIELDS)
      .describe("The selected values; empty clears the block's selection"),
  }),
  "Select values to filter the tab's other blocks",
  {
    description: "The block's selection after the change",
    schema: z.array(z.object({ field: z.string(), value: FilterValueSchema })),
  },
  "Sets or clears the block's cross-filter selection, as a click in Reading does; the tab's other blocks that are filtered by other blocks re-query",
  { ...example, values: [{ field: "region", value: "West" }] },
  (context, input) => {
    target(context, input.docId);
    if (!context.setSelection) throw new CommandError("context_unavailable", "Switch to Reading.");
    const original = findData(context.definition, input.blockId);
    if (!original.crossFilter)
      throw new CommandError("invalid_input", "Clicks in this block don't filter other blocks.");
    const fields = reportFieldIndex(context.model, context.definition);
    const missing = input.values.flatMap((v) =>
      fields.get(v.field)?.role === "dimension" ? [] : [v.field],
    );
    if (missing.length)
      throw new CommandError("invalid_field", "Select values of dimensions.", { fields: missing });
    flushSync(() => context.setSelection?.(input.blockId, input.values));
    return input.values;
  },
);
refreshReport(
  "reports.refresh",
  doc,
  "Refresh report data",
  {
    description: "Published refresh outcomes",
    schema: z.object({
      refreshed: z.literal(true),
      failedBlockIds: z.array(z.string()).optional(),
    }),
  },
  "Recalculates the whole report and publishes its outcomes together",
  { docId },
  (context, input) => {
    target(context, input.docId);
    return context.refresh();
  },
);
/** One section of a sectioned block's results. */
function inSection(
  context: NonNullable<ReturnType<typeof reportView.get>>,
  selected: DataBlock,
  effective: DataBlock,
  results: PartResults,
  value: ResultValue | undefined,
) {
  const section = sectionOf(context.definition, selected);
  if (!section) {
    if (value !== undefined)
      throw new CommandError("invalid_input", "This block's tab has no sections.");
    return { results };
  }
  // Values are the tab's: those in any of its blocks' results that are loaded, and this one's.
  const tab = tabSections(
    section,
    tabBlocks(context.definition, selected.tabId)
      .filter(isDataBlock)
      .flatMap((b) => {
        if (b.id === selected.id) return [{ block: effective, results }];
        const q = blockQueries(b, context.definition, context.model, {
          answers: context.answers,
          drill: context.drills?.[b.id] ?? null,
        });
        if (q.kind !== "ready") return [];
        const state =
          context.refreshView.blockState(q.specs) ??
          readBlockPreview(context.qc, context.modelId, q.specs, context.refreshView.scope);
        return state.status === "success" ? [{ block: q.block, results: state.results }] : [];
      }),
    Number.POSITIVE_INFINITY,
  );
  return {
    results: value === undefined ? results : (tab.results(selected.id, value) ?? {}),
    sections: {
      field: section.field,
      dir: section.dir,
      values: tab.values,
      shown: Math.min(tab.total, MAX_SECTIONS),
      mayBeMissing: tab.mayBeMissing,
    },
  };
}

view(
  "reports.results",
  block.extend({
    section: FilterValueSchema.nullable()
      .optional()
      .describe("One section's value, on a sectioned tab; null is the No value section"),
  }),
  "Read block results for the current report",
  {
    description: "Matching block query results or status",
    schema: z.union([
      z.object({
        state: z.literal("ready"),
        results: z.record(z.string(), QueryResultSchema),
        sections: z
          .object({
            field: z.string(),
            dir: z.enum(["asc", "desc"]),
            values: z.array(ResultValueSchema),
            shown: z.number(),
            mayBeMissing: z.boolean(),
          })
          .optional(),
      }),
      z.object({ state: z.literal("superseded") }),
      z.object({ state: z.literal("pending") }),
      z.object({ kind: z.literal("incomplete"), block: BlockSchema, needs: z.array(z.string()) }),
      z.object({ kind: z.literal("waiting"), block: BlockSchema, prompts: z.array(z.string()) }),
      z.object({ kind: z.literal("invalid"), block: BlockSchema, message: z.string() }),
    ]),
    relatedCommands: ["reports.inspectDraft", "reports.inspectRendering"],
  },
  "Reads every result part for the current draft, prompt answers and drill. On a sectioned tab, also its section values; name one to read only its rows.",
  example,
  async (context, input) => {
    target(context, input.docId);
    const selected = findData(context.definition, input.blockId);
    const q = blockQueries(selected, context.definition, context.model, {
      answers: context.answers,
      drill: context.drills?.[input.blockId] ?? null,
    });
    if (q.kind !== "ready") return q;
    const override = context.refreshView.blockState(q.specs);
    if (override?.status === "error") throw override.error;
    if (override?.status === "pending") return { state: "pending" };
    if (override?.status === "success")
      return {
        state: "ready",
        ...inSection(context, selected, q.block, override.results, input.section),
      };
    const results = await Promise.all(
      queryParts(q.specs).map(async ([name, spec]) => [
        name,
        await context.qc.fetchQuery(
          previewOptions(context.modelId, spec, context.refreshView.scope, context.reportId),
        ),
      ]),
    );
    const current = reportView.get();
    if (
      current?.docId !== context.docId ||
      current.definition !== context.definition ||
      current.answers !== context.answers ||
      current.drills !== context.drills ||
      current.model !== context.model ||
      current.refreshView !== context.refreshView
    )
      return { state: "superseded" };
    return {
      state: "ready",
      ...inSection(context, selected, q.block, Object.fromEntries(results), input.section),
    };
  },
);

reading(
  "reports.inspectRendering",
  block.extend({
    section: z
      .number()
      .int()
      .min(0)
      .max(MAX_SECTIONS - 1)
      .optional()
      .describe("Position of the section on a sectioned tab; the first when left out"),
  }),
  "Inspect a rendered table or crosstab",
  {
    description: "Rendered row counts, overflow and conditional formatting",
    schema: reportRenderingResult,
    notes: [
      "Switch to Reading and let the block render. Dimensions are CSS pixels. fullyVisibleRows counts rows that fit vertically in the current table viewport, excluding space behind the table header. Counts apply to rows rendered on the current page.",
      "formatting lists the rendered cells that a highlight rule or colour scale styles, with the rule's ID and tone; cells left out matched nothing. row and column are zero-based positions on the current page, including a totals row.",
    ],
    relatedCommands: ["reports.results", "blocks.setGeometry", "workspace.setMode"],
  },
  "Reads the browser layout for the current table",
  example,
  (context, input) => {
    target(context, input.docId);
    const selected = findData(context.definition, input.blockId);
    if (selected.type === "chart")
      throw new CommandError("invalid_input", "Select a table or crosstab.");
    return context.inspectRendering?.(input.blockId, input.section) ?? { state: "not_rendered" };
  },
);
