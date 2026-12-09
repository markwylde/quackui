import {
  type BlockContext,
  type BlockQueries,
  blockQueries,
  type DrillState,
} from "@quackui/report";
import type { DataBlock, ModelDefinition, ReportDefinition } from "@quackui/shared";
import { useContext, useEffect, useMemo, useRef } from "react";
import { resultPeriods, selfConsistent, useViewPeriods } from "./periods";
import { ReportRefreshView } from "./refresh";
import { useReportId } from "./report-id";
import { type BlockState, pendingBlock, useBlocksResults } from "./results";
import { ThroughFilters } from "./through";

/** A data block's queries and what they gave. */
export type BlockLoad = {
  q: BlockQueries;
  state: BlockState;
  /** Its data is for another day than the view, and the view couldn't be recalculated. */
  otherDay: boolean;
  /** Tries failed queries again; absent while a refresh decides what shows. */
  retry?: () => void;
};

/** Runs several blocks' queries, holding back results whose dates differ from the view's. */
export function useBlockLoads({
  modelId,
  model,
  report,
  blocks,
  answers,
  drills,
}: {
  modelId: string;
  model: ModelDefinition;
  report: ReportDefinition;
  /** Memoise this: the queries are rebuilt when it changes. */
  blocks: DataBlock[];
  answers?: BlockContext["answers"];
  drills?: Record<string, DrillState | null>;
}): Map<string, BlockLoad> {
  // A report opened by drill-through adds its context to every block.
  const through = useContext(ThroughFilters);
  const queries = useMemo(
    () =>
      blocks.map((b) => ({
        id: b.id,
        q: blockQueries(b, report, model, {
          answers,
          drill: drills?.[b.id] ?? null,
          ...(through ? { through } : {}),
        }),
      })),
    [blocks, report, model, answers, drills, through],
  );
  const refresh = useContext(ReportRefreshView);
  const reportId = useReportId();
  const overrides = queries.map(({ q }) =>
    q.kind === "ready" ? refresh?.blockState(q.specs) : undefined,
  );
  const previews = useBlocksResults(
    modelId,
    queries.map(({ q }, i) => (q.kind === "ready" && !overrides[i] ? q.specs : null)),
    refresh?.scope,
    reportId,
  );
  // A result that resolved a period to other dates than the view shows is held back while the
  // whole view is recalculated, so blocks never show different dates side by side.
  const periods = useViewPeriods();
  const loads = queries.map(({ id, q }, i) => {
    const loaded = overrides[i] ?? (previews[i] as BlockState);
    const found = resultPeriods(loaded.results);
    const agrees =
      !periods || loaded.status !== "success" || (selfConsistent(found) && periods.agrees(found));
    const key = q.kind === "ready" ? JSON.stringify(q.specs) : null;
    return { id, q, loaded, found, agrees, key, preview: overrides[i] ? null : previews[i] };
  });
  useEffect(() => {
    if (!periods) return;
    for (const l of loads) {
      if (l.loaded.status !== "success") continue;
      if (!l.agrees) periods.disagree();
      else {
        periods.adopt(l.found);
        // The last result that agreed stays on screen if recalculation fails, on every tab.
        if (l.key && l.found.length) periods.keep(l.key, l.loaded);
      }
    }
  });
  const out = new Map<string, BlockLoad>();
  for (const l of loads) {
    const kept = !l.agrees && periods?.failed && l.key ? periods.kept(l.key) : undefined;
    out.set(l.id, {
      q: l.q,
      state: l.agrees ? l.loaded : (kept ?? pendingBlock),
      otherDay: !l.agrees && !!periods?.failed && !kept,
      retry: l.preview?.refetch,
    });
  }
  return out;
}

/** Keeps a value while the things it is made from stay the same objects. */
export function useStable<T>(parts: unknown[], make: () => T): T {
  const ref = useRef<{ parts: unknown[]; value: T } | null>(null);
  const prev = ref.current;
  if (!prev || prev.parts.length !== parts.length || parts.some((p, i) => p !== prev.parts[i]))
    ref.current = { parts, value: make() };
  return (ref.current as { value: T }).value;
}
