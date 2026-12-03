import {
  Analyzer,
  baseId,
  labelResolver,
  modelEnv,
  namedFields,
  referencedIds,
  toIds,
} from "@quackui/formula";
import {
  CALC_LIMITS,
  type Calculation,
  CalculationSchema,
  DimensionSchema,
  formatFits,
  HierarchySchema,
  JoinSchema,
  MeasureSchema,
  type ModelDefinition,
  ModelDefinitionSchema,
  type ModelDetailResponse,
  ModelSourceBindingSchema,
  ModelTableSchema,
  newCalculationId,
  ValueFormatSchema,
} from "@quackui/shared";
import { flushSync } from "react-dom";
import { z } from "zod";
import type { Draft } from "@/documents/ModelEditor";
import { commandBinding, commandsFor } from "./binding";
import { CommandError } from "./commands";
import { formulaLanguageNotes } from "./report-help";
import { getBrowserWorkspace } from "./workspace";

const itemSchemas = {
  tables: ModelTableSchema,
  dimensions: DimensionSchema,
  measures: MeasureSchema,
  joins: JoinSchema,
  hierarchies: HierarchySchema,
};
const kinds = z.enum(["tables", "dimensions", "measures", "joins", "hierarchies"]);
type Kind = z.output<typeof kinds>;
const editor = commandBinding<{
  docId: string;
  draft: Draft;
  dirty: boolean;
  selected: string | null;
  problems: unknown[];
  ready: boolean;
  select: (id: string) => void;
  next: () => void;
  accept: (id: string) => void;
  remove: (kind: Kind, id: string) => void;
  update: (draft: Draft) => void;
  save: () => Promise<ModelDetailResponse>;
} | null>();
export const useModelCommands = editor.useBinding;
const define = commandsFor({ get: () => editor.get() ?? undefined });
type Editor = NonNullable<ReturnType<typeof editor.get>>;
const doc = z.strictObject({ docId: z.string() });
const item = doc.extend({ kind: kinds, itemId: z.string() });
const docId = "modelDraft:draft-id";
const example = { docId, kind: "dimensions", itemId: "region" } as const;

function target(context: Editor, id: string) {
  const ws = getBrowserWorkspace();
  if (ws?.shell.user.role !== "admin")
    throw new CommandError("forbidden", "Model editing requires admin.");
  if (context.docId !== id || ws.ws.get().active !== id || ws.route.type !== "doc")
    throw new CommandError("target_changed", "Activate the appropriate model editor.");
}
function existing(context: Editor, input: z.output<typeof item>) {
  target(context, input.docId);
  if (!context.draft.definition[input.kind].some(({ id }) => id === input.itemId))
    throw new CommandError("not_found", "Model item is missing.");
}
define(
  "models.inspectDraft",
  doc,
  "Inspect a live model draft",
  "Definition, sources, review and validation state",
  "Reads the editor",
  { docId },
  (context, { docId }) => {
    target(context, docId);
    return {
      docId,
      draft: context.draft,
      dirty: context.dirty,
      selected: context.selected,
      problems: context.problems,
    };
  },
);
define(
  "models.selectItem",
  item,
  "Select a model item",
  "Selected item ID",
  "Changes visible properties",
  example,
  (context, input) => {
    existing(context, input);
    flushSync(() => context.select(input.itemId));
    return { itemId: input.itemId };
  },
);
define(
  "models.reviewNext",
  doc,
  "Select the next item needing review",
  "Selected item ID",
  "Changes the selection",
  { docId },
  (context, { docId }) => {
    target(context, docId);
    flushSync(context.next);
    return { itemId: editor.get()?.selected };
  },
);
define(
  "models.acceptItem",
  item,
  "Accept an inferred item",
  "Reviewed item ID",
  "Marks the item reviewed in the draft",
  example,
  (context, input) => {
    existing(context, input);
    flushSync(() => context.accept(input.itemId));
    return { itemId: input.itemId };
  },
);
define(
  "models.removeItem",
  item,
  "Remove a model item",
  "Removed item ID",
  "Removes the item and its dependent definition entries",
  example,
  (context, input) => {
    existing(context, input);
    flushSync(() => context.remove(input.kind, input.itemId));
    return { itemId: input.itemId };
  },
);

const itemValue = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tables"), item: itemSchemas.tables }),
  z.object({ kind: z.literal("dimensions"), item: itemSchemas.dimensions }),
  z.object({ kind: z.literal("measures"), item: itemSchemas.measures }),
  z.object({ kind: z.literal("joins"), item: itemSchemas.joins }),
  z.object({ kind: z.literal("hierarchies"), item: itemSchemas.hierarchies }),
]);
const exampleDimension = {
  kind: "dimensions",
  item: {
    id: "region",
    label: "Region",
    table: { alias: "sales", schema: "main", table: "orders" },
    column: "region",
    kind: "text",
  },
} as const;

for (const [id, add] of [
  ["models.addItem", true],
  ["models.editItem", false],
] as const) {
  define(
    id,
    doc.extend({ value: itemValue }),
    add ? "Add a model item" : "Replace a model item",
    "Committed item ID",
    "Updates the live definition and marks this item reviewed",
    { docId, value: exampleDimension },
    (context, { docId, value }) => {
      target(context, docId);
      const { kind, item } = value;
      const { definition } = context.draft;
      const entries = definition[kind] as { id: string }[];
      const found = entries.some(({ id }) => id === item.id);
      if (add === found)
        throw new CommandError(add ? "duplicate_item" : "not_found", "Check the item ID.");
      const replacement = {
        ...item,
        inference: { confidence: "sure", reason: "Edited", reviewed: true },
      };
      const next = add
        ? [...entries, replacement]
        : entries.map((entry) => (entry.id === item.id ? replacement : entry));
      flushSync(() =>
        context.update({
          ...context.draft,
          definition: { ...definition, [kind]: next } as ModelDefinition,
        }),
      );
      return { itemId: item.id };
    },
  );
}
define(
  "models.setFormat",
  doc.extend({
    kind: z.enum(["dimensions", "measures"]),
    itemId: z.string(),
    format: ValueFormatSchema.nullable(),
  }),
  "Set a field's default format",
  "The item's default format; null when it has none",
  "Sets how a dimension or measure reads wherever a report doesn't format it; null clears it. A dimension's default must fit its kind: date formats for date, number formats for number.",
  {
    docId,
    kind: "measures",
    itemId: "m:revenue",
    format: { kind: "currency", currency: "GBP", decimals: 2 },
  },
  (context, { format, ...input }) => {
    existing(context, input);
    const { definition } = context.draft;
    if (input.kind === "dimensions" && format) {
      const kind = definition.dimensions.find((d) => d.id === input.itemId)?.kind ?? "text";
      if (!formatFits(format, kind))
        throw new CommandError(
          "invalid_input",
          `A ${format.kind} format doesn't fit a ${kind} dimension.`,
        );
    }
    const entries = definition[input.kind] as { id: string; format?: unknown }[];
    const next = entries.map((entry) => {
      if (entry.id !== input.itemId) return entry;
      const { format: _old, ...rest } = entry;
      return format ? { ...rest, format } : rest;
    });
    flushSync(() =>
      context.update({
        ...context.draft,
        definition: { ...definition, [input.kind]: next } as ModelDefinition,
      }),
    );
    return format ?? null;
  },
);
define(
  "models.setMetadata",
  doc.extend({
    name: z.string().max(200).optional(),
    description: z.string().max(2000).optional(),
  }),
  "Set model details",
  "Current metadata",
  "Changes draft name and description",
  { docId, name: "Sales" },
  (context, { docId, ...patch }) => {
    target(context, docId);
    flushSync(() => context.update({ ...context.draft, ...patch }));
    return patch;
  },
);
define(
  "models.setSources",
  doc.extend({
    sources: z.array(ModelSourceBindingSchema).min(1),
    definition: ModelDefinitionSchema.optional(),
  }),
  "Change model source bindings",
  "Current bindings",
  "Changes source bindings and optionally replaces references in the definition",
  { docId, sources: [{ alias: "sales", sourceId: "00000000-0000-4000-8000-000000000001" }] },
  (context, { docId, sources, definition }) => {
    target(context, docId);
    if (new Set(sources.map(({ alias }) => alias)).size !== sources.length)
      throw new CommandError("invalid_input", "Aliases must be unique.");
    flushSync(() =>
      context.update({
        ...context.draft,
        sources,
        definition: definition ?? context.draft.definition,
      }),
    );
    return sources;
  },
);
const role = z.enum(["dimension", "measure"]);
const calculationNotes = [
  ...formulaLanguageNotes,
  "Formulas name fields in brackets by ID or label; they are stored with IDs (mc: calculation IDs).",
  "Deleting a calculation another model calculation uses is refused. Reports that use one are flagged when the model is saved.",
];
define(
  "models.checkFormula",
  doc.extend({ formula: z.string().max(CALC_LIMITS.formulaChars), role }),
  "Check a model formula",
  {
    description: "The result type, or the problem and where it is",
    schema: z.union([
      z.object({ ok: z.literal(true), kind: z.enum(["text", "number", "date", "boolean"]) }),
      z.object({ ok: z.literal(false), message: z.string(), start: z.number(), end: z.number() }),
    ]),
    relatedCommands: ["models.setCalculation", "models.inspectDraft"],
    notes: calculationNotes,
  },
  "Reads the draft; changes nothing",
  { docId, formula: "[Net amount] / [Quantity]", role: "measure" },
  (context, { docId, formula, role }) => {
    target(context, docId);
    const def = context.draft.definition;
    const r = new Analyzer(modelEnv(def), labelResolver(namedFields(def))).check(formula, role);
    return r.ok
      ? { ok: true as const, kind: r.analysis.kind }
      : { ok: false as const, message: r.error.message, start: r.error.start, end: r.error.end };
  },
);
define(
  "models.setCalculation",
  doc.extend({
    calculation: z.strictObject({
      id: z
        .string()
        .regex(/^mc:[^~]+$/)
        .optional()
        .describe("An existing model calculation to replace; omit to create one"),
      label: z.string().trim().min(1).max(200),
      role,
      formula: z.string().min(1).max(CALC_LIMITS.formulaChars),
      description: z.string().max(1000).optional(),
    }),
  }),
  "Create or change a model calculation",
  {
    description: "The calculation as stored",
    schema: CalculationSchema,
    relatedCommands: ["models.checkFormula", "models.deleteCalculation", "models.save"],
    notes: calculationNotes,
  },
  "Changes the draft; refused when the formula has a problem",
  {
    docId,
    calculation: { label: "Net per unit", role: "measure", formula: "[Net amount] / [Quantity]" },
  },
  (context, { docId, calculation: input }) => {
    target(context, docId);
    const def = context.draft.definition;
    const calcs = def.calculations ?? [];
    if (input.id && !calcs.some((c) => c.id === input.id))
      throw new CommandError("not_found", "Calculation is not in this model.");
    if (!input.id && calcs.length >= CALC_LIMITS.modelCalculations)
      throw new CommandError(
        "calculation_refused",
        `A model can have at most ${CALC_LIMITS.modelCalculations} calculations`,
      );
    const fold = (x: string) => x.trim().toLowerCase();
    const others = [...def.dimensions, ...def.measures, ...calcs].filter((x) => x.id !== input.id);
    if (others.some((x) => fold(x.label) === fold(input.label)))
      throw new CommandError(
        "calculation_refused",
        `Another field is already called "${input.label}"`,
      );
    const rest = { ...def, calculations: calcs.filter((c) => c.id !== input.id) };
    const formula = toIds(input.formula, namedFields(rest));
    if (formula === null) throw new CommandError("invalid_formula", "This formula can't be read.");
    const taken = new Set([
      ...def.tables.map((t) => t.id),
      ...def.joins.map((j) => j.id),
      ...def.hierarchies.map((h) => h.id),
      ...others.map((x) => x.id),
    ]);
    const next: Calculation = {
      id: input.id ?? newCalculationId("mc:", input.label, taken),
      label: input.label,
      role: input.role,
      formula,
      ...(input.description ? { description: input.description } : {}),
    };
    const checked = new Analyzer(modelEnv(rest)).check(formula, input.role, next.id);
    if (!checked.ok) throw new CommandError("invalid_formula", checked.error.message);
    const calculations = input.id
      ? calcs.map((c) => (c.id === input.id ? next : c))
      : [...calcs, next];
    flushSync(() => context.update({ ...context.draft, definition: { ...def, calculations } }));
    return next;
  },
);
define(
  "models.deleteCalculation",
  doc.extend({ calculationId: z.string().min(1) }),
  "Delete a model calculation",
  {
    description: "The deleted calculation's ID",
    schema: z.object({ calculationId: z.string() }),
    relatedCommands: ["models.inspectDraft", "models.setCalculation"],
    notes: calculationNotes,
  },
  "Changes the draft; refused while another model calculation uses it",
  { docId, calculationId: "mc:net_per_unit" },
  (context, { docId, calculationId }) => {
    target(context, docId);
    const def = context.draft.definition;
    const calcs = def.calculations ?? [];
    if (!calcs.some((c) => c.id === calculationId))
      throw new CommandError("not_found", "Calculation is not in this model.");
    const users = calcs.filter(
      (c) =>
        c.id !== calculationId && referencedIds(c.formula).some((r) => baseId(r) === calculationId),
    );
    if (users.length)
      throw new CommandError("calculation_refused", "Other calculations use this one.", {
        uses: users.map((c) => c.label),
      });
    const rest = calcs.filter((c) => c.id !== calculationId);
    const { calculations: _old, ...without } = def;
    flushSync(() =>
      context.update({
        ...context.draft,
        definition: rest.length ? { ...def, calculations: rest } : without,
      }),
    );
    return { calculationId };
  },
);
define(
  "models.validate",
  doc,
  "Validate a model draft",
  "Readiness and current problems",
  "Reads editor validation",
  { docId },
  (context, { docId }) => {
    target(context, docId);
    return { ready: context.ready, problems: context.problems };
  },
);
define(
  "models.save",
  doc,
  "Save a model draft",
  "Saved model and version",
  "Persists the draft and opens the saved model",
  { docId },
  (context, { docId }) => {
    target(context, docId);
    return context.save();
  },
);
