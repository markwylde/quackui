/** What a share link's viewer receives, built field by field (expiring-share-links D6). */
import { blockFields, describeContext, hasMasked } from "@quackui/report";
import {
  type Block,
  type DataBlock,
  isDataBlock,
  type QueryResult,
  type ReportDefinition,
  type ReportFilter,
  type ResolvedPeriodInfo,
  type RunAnswers,
  type RunLabels,
  type RunPart,
  type ShareBlockData,
  type ShareResult,
  type ShareView,
} from "@quackui/shared";
import type { Planned } from "../export/service.ts";
import type { Loaded } from "../query/service.ts";

/** All a viewer learns about a block that failed, isn't set up or uses a field the link lacks. */
export const CANT_SHOW = "This block can’t be shown.";

/** A result as a link shows it: only the fields a viewer needs, model default formats included. */
export const shareResult = (r: QueryResult): ShareResult => ({
  columns: r.columns.map(({ id, label, role, kind, type, masked, format }) => ({
    id,
    label,
    role,
    kind,
    type,
    ...(masked ? { masked } : {}),
    ...(format ? { format } : {}),
  })),
  rows: r.rows,
  rowCount: r.rowCount,
  truncated: r.truncated,
  ...(r.limitedPartitions ? { limitedPartitions: r.limitedPartitions } : {}),
  ...(r.folds ? { folds: r.folds } : {}),
});

/** A block that can't be shown, with nothing of what it was made of but its title and place. */
const placeholder = (b: DataBlock): Block => ({
  type: "table",
  id: b.id,
  tabId: b.tabId,
  ...(b.title === undefined ? {} : { title: b.title }),
  layout: b.layout,
  columns: [],
  filters: [],
  sort: [],
});

/** The values a prompt filters by, as `describeContext` reads them. */
const promptValues = (f: ReportFilter, answers: RunAnswers) => {
  const answer = answers[f.id];
  if (answer === null) return [];
  return answer?.length ? answer : (f.values ?? []);
};

export function shareView(from: {
  title: string;
  def: ReportDefinition;
  loaded: Loaded;
  planned: Planned[];
  labels: RunLabels;
  answers: RunAnswers;
  producedAt: string;
  maxRows: number;
  assets: ShareView["assets"];
}): ShareView {
  const { def, loaded, labels, answers } = from;
  const planned = new Map(from.planned.map((p) => [p.block.id, p]));
  const blocks: Record<string, ShareBlockData> = {};
  const shown: DataBlock[] = [];
  const results: QueryResult[] = [];
  const drawn = def.blocks.map((block): Block => {
    if (!isDataBlock(block)) return block;
    const p = planned.get(block.id);
    if (p?.input.status !== "ok") {
      blocks[block.id] = { status: "unavailable", message: CANT_SHOW };
      return placeholder(block);
    }
    const parts = Object.entries(p.input.results) as [RunPart, QueryResult | undefined][];
    blocks[block.id] = {
      status: "ok",
      results: Object.fromEntries(
        parts.flatMap(([part, r]) => (r ? [[part, shareResult(r)]] : [])),
      ),
    };
    for (const [, r] of parts) if (r) results.push(r);
    const effective = { ...p.effective, filters: [] };
    shown.push(effective);
    return effective;
  });

  const tabsShown = new Set(shown.map((b) => b.tabId));
  const tabs = def.tabs.map(({ id, name, section }) => ({
    id,
    name,
    ...(section && tabsShown.has(id) ? { section } : {}),
  }));
  const used = new Set([
    ...shown.flatMap(blockFields),
    ...tabs.flatMap((t) => (t.section ? [t.section.field] : [])),
  ]);
  const fieldLabels: Record<string, string> = {};
  for (const id of used) {
    const label = labels.fields[id];
    if (label !== undefined) fieldLabels[id] = label;
  }
  for (const c of results.flatMap((r) => r.columns)) fieldLabels[c.id] ??= c.label;

  // Only of the model's own fields the link has in full: a report formula may read others.
  const full = new Set(
    [...loaded.definition.dimensions, ...(loaded.definition.calculations ?? [])]
      .map((f) => f.id)
      .filter((id) => !loaded.masked.has(id)),
  );
  const prompts = def.filters.filter((f) => f.prompt && full.has(f.field));
  const facts = describeContext({ ...def, filters: prompts }, answers, labels);
  const asked = new Set(
    prompts.flatMap((f) =>
      f.op === "in_period" ? promptValues(f, answers).map((v) => JSON.stringify([f.field, v])) : [],
    ),
  );
  const periods = new Map<string, ResolvedPeriodInfo>();
  for (const p of results.flatMap((r) => r.resolvedPeriods ?? [])) {
    const key = JSON.stringify([p.field, p.period]);
    if (asked.has(key)) periods.set(key, { ...p, field: labels.fields[p.field] ?? p.field });
  }

  return {
    title: from.title,
    producedAt: from.producedAt,
    facts,
    periods: [...periods.values()],
    ...(loaded.rows.restricted ? { rowScope: loaded.rows.scope } : {}),
    columnsMasked: hasMasked(results),
    definition: {
      filters: [],
      layout: def.layout,
      tabs,
      blocks: drawn,
      ...(def.timeZone === undefined ? {} : { timeZone: def.timeZone }),
    },
    blocks,
    labels: fieldLabels,
    maxRows: from.maxRows,
    assets: from.assets,
  };
}
