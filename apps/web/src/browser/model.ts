import {
  DimensionSchema,
  HierarchySchema,
  JoinSchema,
  MeasureSchema,
  type ModelDefinition,
  ModelDefinitionSchema,
  type ModelDetailResponse,
  ModelSourceBindingSchema,
  ModelTableSchema,
} from "@quackui/shared";
import { flushSync } from "react-dom";
import { z } from "zod";
import type { Draft } from "@/documents/ModelEditor";
import { commandBinding, commandsFor } from "./binding";
import { CommandError } from "./commands";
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
