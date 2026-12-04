import {
  type BlockQueries,
  type BlockSpecs,
  blockFields,
  blockQueries,
  type DrillState,
  describeContext,
  hasMasked,
  type Selections,
} from "@quackui/report";
import {
  type Block,
  type ExportNotice,
  isDataBlock,
  type ModelDefinition,
  type PromptAnswer,
  type QueryResult,
  type RenderBlockData,
  type RenderPayload,
  type ReportDefinition,
  type ResolvedPeriodInfo,
  type RowScope,
  type RunDetail,
} from "@quackui/shared";
import { type BlockState, describeError } from "@/components/report/results";
import { PRINT_MAX_ROWS } from "./layout";

/** What the app prints: images come from this report's own route, not from the payload. */
export type PrintPayload = RenderPayload & {
  imageReport?: string;
  /** Draw images from data URLs: the app's content policy has no object URLs. */
  inlineImages?: boolean;
};

/** A definition with only the tab on screen, which is what Print prints. */
export const onlyTab = (def: ReportDefinition, tabId: string): ReportDefinition => ({
  ...def,
  tabs: def.tabs.filter((t) => t.id === tabId),
  blocks: def.blocks.filter((b) => b.tabId === tabId),
});

/** Why a block that isn't ready has no data, in the viewer's words. */
export function notReadyMessage(
  q: Exclude<BlockQueries, { kind: "ready" }>,
  promptLabel: (id: string) => string,
) {
  if (q.kind === "incomplete") return "Not set up yet.";
  if (q.kind === "waiting")
    return `Answer ${q.prompts.map((p) => `“${promptLabel(p)}”`).join(" and ")} to see this block.`;
  return q.message;
}

/** Each distinct period date range among results, as the screen shows them. */
export function resultPeriodList(
  results: Partial<Record<string, QueryResult>>[],
): ResolvedPeriodInfo[] {
  const seen = new Map<string, ResolvedPeriodInfo>();
  for (const r of results)
    for (const q of Object.values(r))
      for (const p of q?.resolvedPeriods ?? []) seen.set(JSON.stringify([p.field, p.period]), p);
  return [...seen.values()];
}

/** Says so when results have values masked by column security. */
const maskNotices = (results: Partial<Record<string, QueryResult>>[]): ExportNotice[] =>
  hasMasked(results.flatMap((r) => Object.values(r)))
    ? [{ code: "columns_masked", message: "Some columns are masked by column security" }]
    : [];

/** The narrowest row scope among results: none, then limited, then unrestricted. */
export function resultRowScope(
  results: Partial<Record<string, QueryResult>>[],
): RowScope | undefined {
  const scopes = results.flatMap((r) => Object.values(r).map((q) => q?.rowScope));
  return scopes.includes("none")
    ? "none"
    : scopes.includes("limited")
      ? "limited"
      : scopes.includes("unrestricted")
        ? "unrestricted"
        : undefined;
}

const latest = (results: Partial<Record<string, QueryResult>>[]) =>
  results
    .flatMap((r) => Object.values(r).map((q) => q?.ranAt ?? ""))
    .filter(Boolean)
    .sort()
    .at(-1);

/** Labels for every field the report's blocks and filters use. */
function fieldLabels(def: ReportDefinition, blocks: Block[], label: (id: string) => string) {
  const ids = new Set<string>();
  const data = blocks.filter(isDataBlock);
  for (const b of data) for (const id of blockFields(b)) ids.add(id);
  for (const f of def.filters) ids.add(f.field);
  for (const b of data) for (const f of b.filters) ids.add(f.field);
  for (const t of def.tabs) if (t.section) ids.add(t.section.field);
  return Object.fromEntries([...ids].map((id) => [id, label(id)]));
}

/**
 * What a live report view prints: the results it already holds (nothing is fetched again), with
 * the dates on screen, the prompt answers and each block's drill.
 */
export function livePrintPayload({
  title,
  def,
  model,
  answers,
  drills,
  selections,
  read,
  label,
  promptLabel,
  blockName,
}: {
  title: string;
  def: ReportDefinition;
  model: ModelDefinition;
  answers?: Record<string, PromptAnswer | undefined>;
  drills?: Record<string, DrillState | null>;
  selections?: Selections;
  /** The results on screen for a block's queries. */
  read: (specs: BlockSpecs) => BlockState;
  label: (id: string) => string;
  promptLabel: (id: string) => string;
  blockName: (block: Block) => string;
}): RenderPayload {
  const blocks: Record<string, RenderBlockData> = {};
  const effective: Block[] = [];
  const held: Partial<Record<string, QueryResult>>[] = [];
  for (const block of def.blocks) {
    if (!isDataBlock(block)) {
      effective.push(block);
      continue;
    }
    const q = blockQueries(block, def, model, { answers, drill: drills?.[block.id] ?? null });
    effective.push(q.block);
    if (q.kind !== "ready") {
      blocks[block.id] = { status: "unavailable", message: notReadyMessage(q, promptLabel) };
      continue;
    }
    const state = read(q.specs);
    if (state.status === "success") {
      blocks[block.id] = { status: "ok", results: state.results };
      held.push(state.results);
    } else
      blocks[block.id] = {
        status: "unavailable",
        message:
          state.status === "error"
            ? describeError(state.error, label).message
            : "This block hadn’t finished loading.",
      };
  }
  const prompts = Object.fromEntries(
    def.filters.flatMap((f) => (f.prompt ? [[f.id, promptLabel(f.id)]] : [])),
  );
  const labels = fieldLabels(def, [...def.blocks, ...effective], label);
  const names = new Map(def.blocks.map((b) => [b.id, blockName(b)]));
  return {
    title,
    source: "live",
    producedAt: latest(held) ?? new Date().toISOString(),
    facts: describeContext(
      def,
      answers ?? {},
      { fields: labels, prompts },
      {
        drill: drills,
        selections,
        blockTitle: (id) => names.get(id) ?? id,
      },
    ),
    periods: resultPeriodList(held),
    notices: maskNotices(held),
    rowScope: resultRowScope(held),
    definition: { ...def, blocks: effective },
    blocks,
    labels,
    maxRows: PRINT_MAX_ROWS,
    assets: {},
  };
}

/** What a finished run prints: its recorded results and dates. */
export function runPrintPayload(
  run: RunDetail,
  blocks: Record<string, RenderBlockData>,
): RenderPayload {
  const labels = run.labels ?? { fields: {}, prompts: {} };
  const held = Object.values(blocks).flatMap((b) => (b.status === "ok" ? [b.results] : []));
  return {
    title: run.report.name,
    source: "run",
    producedAt: run.finishedAt ?? run.startedAt ?? run.queuedAt,
    facts: describeContext(run.definition, run.answers, labels),
    periods: run.resolvedPeriods ?? resultPeriodList(held),
    notices: maskNotices(held),
    rowScope: resultRowScope(held),
    definition: run.definition,
    blocks,
    labels: labels.fields,
    maxRows: PRINT_MAX_ROWS,
    assets: {},
  };
}
