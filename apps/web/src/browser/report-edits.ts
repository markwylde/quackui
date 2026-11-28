import {
  type MeasureKinds,
  nextId,
  placeNew,
  reduce,
  snapTo,
  validateReport,
} from "@quackui/report";
import {
  type Block,
  type BlockLayout,
  BlockLayoutSchema,
  BlockSchema,
  ChartBlockSchema,
  CrosstabBlockSchema,
  defaultChartConfig,
  MAX_REPORT_BLOCKS,
  MAX_REPORT_FILTERS,
  type ModelDefinition,
  type ReportDefinition,
  ReportFilterSchema,
  TableBlockSchema,
} from "@quackui/shared";
import { z } from "zod";
import type { Doc } from "@/components/report/canvas/history";
import { CommandError } from "./commands";

const blockPlacement = { layout: BlockLayoutSchema.optional() };
const newBlockSchema = z.discriminatedUnion("type", [
  TableBlockSchema.omit({ id: true, layout: true }).extend(blockPlacement),
  ChartBlockSchema.omit({ id: true, layout: true }).extend(blockPlacement),
  CrosstabBlockSchema.omit({ id: true, layout: true }).extend(blockPlacement),
]);

export const reportEdits = z
  .array(
    z.discriminatedUnion("type", [
      z.strictObject({
        type: z.literal("setMetadata"),
        name: z.string().trim().min(1).max(200).optional(),
        description: z.string().max(2000).optional(),
      }),
      z.strictObject({
        type: z.literal("setLayout"),
        mode: z.enum(["free", "grid"]).optional(),
        snap: z.boolean().optional(),
      }),
      z.strictObject({
        type: z.literal("setFilters"),
        filters: z.array(ReportFilterSchema).max(MAX_REPORT_FILTERS),
      }),
      z.strictObject({ type: z.literal("addBlock"), block: newBlockSchema }),
      z.strictObject({ type: z.literal("replaceBlock"), block: BlockSchema }),
      z.strictObject({ type: z.literal("removeBlock"), blockId: z.string().min(1) }),
    ]),
  )
  .min(1)
  .max(100);

export function commandGeometry(def: ReportDefinition, rect: BlockLayout): BlockLayout {
  if (def.layout.mode !== "free" || !def.layout.snap) return rect;
  const { x, y, w, h } = rect;
  return { x: snapTo(x, true), y: snapTo(y, true), w: snapTo(w, true), h: snapTo(h, true) };
}

export function applyReportEdits(
  original: Doc,
  model: ModelDefinition,
  edits: z.output<typeof reportEdits>,
  kinds?: MeasureKinds,
) {
  let draft = original;
  const addedBlockIds = new Set<string>();
  for (const [index, edit] of edits.entries()) {
    const { def } = draft;
    switch (edit.type) {
      case "setMetadata": {
        const { type: _type, ...metadata } = edit;
        draft = { ...draft, ...metadata };
        break;
      }
      case "setLayout":
        draft = {
          ...draft,
          def: reduce(def, { type: "reportLayout", mode: edit.mode, snap: edit.snap }),
        };
        break;
      case "setFilters":
        draft = { ...draft, def: reduce(def, { type: "filters", filters: edit.filters }) };
        break;
      case "addBlock": {
        if (def.blocks.length >= MAX_REPORT_BLOCKS)
          throw new CommandError("block_limit", "The report has no room for another block.", {
            index,
          });
        const id = nextId(
          "b",
          def.blocks.map((block) => block.id),
        );
        const layout = edit.block.layout
          ? commandGeometry(def, edit.block.layout)
          : placeNew(
              def.blocks.map((block) => block.layout),
              edit.block.type,
              def.layout.mode,
              def.layout.snap,
            );
        const block: Block =
          edit.block.type === "chart" && !edit.block.chartConfig
            ? { ...edit.block, id, layout, chartConfig: defaultChartConfig() }
            : { ...edit.block, id, layout };
        const updated = reduce(def, { type: "place", block });
        if (updated === def)
          throw new CommandError("invalid_layout", "The block does not fit the report grid.", {
            index,
          });
        draft = { ...draft, def: updated };
        addedBlockIds.add(id);
        break;
      }
      case "replaceBlock":
      case "removeBlock": {
        const id = edit.type === "replaceBlock" ? edit.block.id : edit.blockId;
        if (!def.blocks.some((block) => block.id === id))
          throw new CommandError("not_found", "Block is not in this report.", {
            index,
            blockId: id,
          });
        const action =
          edit.type === "replaceBlock"
            ? ({ type: "block", id, block: edit.block } as const)
            : ({ type: "remove", id } as const);
        if (edit.type === "removeBlock") addedBlockIds.delete(id);
        draft = { ...draft, def: reduce(def, action) };
        break;
      }
    }
  }
  const problems = validateReport(draft.def, model, kinds);
  if (problems.length)
    throw new CommandError("invalid_report", "The group would leave the report invalid.", {
      problems,
    });
  return {
    draft,
    addedBlockIds: [...addedBlockIds],
  };
}
