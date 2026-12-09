import { type BlockContext, type BlockSpecs, blockQueries, type DrillState } from "@quackui/report";
import {
  type Block,
  type DataBlock,
  isDataBlock,
  type ModelDefinition,
  type QueryBatchResponse,
  type QuerySpec,
  type ReportDefinition,
} from "@quackui/shared";
import { useQueryClient } from "@tanstack/react-query";
import { RotateCw } from "lucide-react";
import {
  createContext,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { CommandError } from "@/browser/commands";
import { ApiError, api } from "@/lib/api";
import { formatBytes, timeAgo } from "@/lib/format";
import type { Command } from "@/shell/Ribbon";
import type { StatusItem } from "@/shell/Status";
import { useReportId } from "./report-id";
import {
  type BlockState,
  type PreviewScope,
  pendingBlock,
  queryParts,
  readBlockPreview,
  reportPreviewKey,
  type SpecName,
} from "./results";

type PlannedBlock = {
  block: DataBlock;
  specs: BlockSpecs;
  key: string;
  parts: [SpecName, number][];
};

const blockKey = (version: number, specs: BlockSpecs) => JSON.stringify([version, specs]);

function buildPlan(
  definition: ReportDefinition,
  model: ModelDefinition,
  version: number,
  answers?: BlockContext["answers"],
  drills?: Record<string, DrillState | null>,
  through?: BlockContext["through"],
) {
  const specs: QuerySpec[] = [];
  const indexes = new Map<string, number>();
  const blocks = new Map<string, PlannedBlock>();
  for (const block of definition.blocks) {
    if (!isDataBlock(block)) continue;
    const q = blockQueries(block, definition, model, {
      answers,
      drill: drills?.[block.id],
      ...(through ? { through } : {}),
    });
    if (q.kind !== "ready") continue;
    const parts: PlannedBlock["parts"] = queryParts(q.specs).map(([name, spec]) => {
      const key = JSON.stringify(spec);
      let index = indexes.get(key);
      if (index === undefined) {
        index = specs.length;
        indexes.set(key, index);
        specs.push(spec);
      }
      return [name, index];
    });
    blocks.set(block.id, { block, specs: q.specs, key: blockKey(version, q.specs), parts });
  }
  const key = JSON.stringify([...blocks].map(([id, b]) => [id, b.key]).sort());
  return { blocks, specs, key };
}

type Plan = ReturnType<typeof buildPlan>;
type Outcomes = Map<string, BlockState>;

export type RefreshPublication = {
  generation: string;
  key: string;
  outcomes: Outcomes;
  completedAt: string;
  failedBlockIds: string[];
};

let nextGeneration = 0;

function publish(plan: Plan, response: QueryBatchResponse): RefreshPublication {
  if (response.outcomes.length !== plan.specs.length) {
    throw new Error("Refresh response did not contain an outcome for every query");
  }
  const outcomes: Outcomes = new Map();
  const failedBlockIds: string[] = [];
  for (const [id, block] of plan.blocks) {
    const results: BlockState["results"] = {};
    let error: ApiError | null = null;
    for (const [name, index] of block.parts) {
      const outcome = response.outcomes[index];
      if (!outcome) throw new Error("Missing query outcome");
      if ("error" in outcome) {
        const { code, message, details } = outcome.error;
        const status =
          code === "invalid_query"
            ? 400
            : code.startsWith("row_security_") || code === "column_masked"
              ? 403
              : 422;
        error = new ApiError(status, code, message, details);
        break;
      }
      results[name] = outcome.result;
    }
    if (error) failedBlockIds.push(id);
    outcomes.set(
      block.key,
      error
        ? { status: "error", error, results: {} }
        : {
            status: "success",
            error: null,
            results,
          },
    );
  }
  return {
    generation: String(++nextGeneration),
    key: plan.key,
    outcomes,
    completedAt: response.completedAt,
    failedBlockIds,
  };
}

export type RefreshView = {
  scope?: PreviewScope;
  blockState: (specs: BlockSpecs) => BlockState | undefined;
};
export const ReportRefreshView = createContext<RefreshView | null>(null);

type RefreshReturn = { refreshed: true; failedBlockIds?: string[] };
type Pending = { key: string; frozen: Outcomes };
type Running = { key: string; controller: AbortController; promise: Promise<RefreshReturn> };

export function useReportRefresh({
  docId,
  modelId,
  version,
  model,
  definition,
  shown = definition,
  answers,
  drills,
  through,
  publication,
  setPublication,
  flushPreview,
  blockName,
}: {
  docId: string;
  modelId: string;
  version: number;
  model: ModelDefinition;
  definition: ReportDefinition;
  shown?: ReportDefinition;
  answers?: BlockContext["answers"];
  drills?: Record<string, DrillState | null>;
  /** Context filters of a report opened by drill-through. */
  through?: BlockContext["through"];
  publication: RefreshPublication | null;
  setPublication: (publication: RefreshPublication) => void;
  flushPreview?: () => void;
  blockName: (block: Block) => string;
}) {
  const qc = useQueryClient();
  const reportId = useReportId();
  const plan = useMemo(
    () => buildPlan(definition, model, version, answers, drills, through),
    [definition, model, version, answers, drills, through],
  );
  const [pending, setPending] = useState<Pending | null>(null);
  const [held, setHeld] = useState<Pending | null>(null);
  const [failure, setFailure] = useState<{ key: string | null; text: string } | null>(null);
  const [modelReload, setModelReload] = useState<{ version: number; fetching: boolean } | null>(
    null,
  );
  const running = useRef<Running | null>(null);
  useLayoutEffect(() => {
    setPending((old) => (old?.key === plan.key ? old : null));
    setHeld((old) => (old?.key === plan.key ? old : null));
    setFailure((old) => (old && (old.key === null || old.key === plan.key) ? old : null));
    return () => {
      const old = running.current;
      running.current = null;
      old?.controller.abort();
    };
  }, [plan.key]);

  const scope = useMemo<PreviewScope | undefined>(() => {
    if (publication) return { docId, modelVersion: version, generation: publication.generation };
    if (modelReload && modelReload.version !== version) {
      return { docId, modelVersion: version, generation: "model-reloaded" };
    }
  }, [publication, docId, version, modelReload]);
  const reloading = modelReload?.version === version && modelReload.fetching;
  const busy = pending?.key === plan.key;
  const view = useMemo<RefreshView>(
    () => ({
      scope,
      blockState(specs) {
        const key = blockKey(version, specs);
        if (pending?.key === plan.key) return pending.frozen.get(key) ?? pendingBlock;
        return (
          (held?.key === plan.key ? held.frozen.get(key) : undefined) ??
          publication?.outcomes.get(key)
        );
      },
    }),
    [scope, version, pending, held, plan.key, publication],
  );

  const run = (): Promise<RefreshReturn> => {
    if (running.current?.key === plan.key) return running.current.promise;
    if (reloading) {
      return Promise.reject(new CommandError("model_version_mismatch", "The model is reloading"));
    }
    if (!plan.specs.length) {
      return Promise.reject(new CommandError("no_ready_blocks", "No blocks are ready to refresh"));
    }
    const controller = new AbortController();
    const displayed =
      definition === shown ? plan : buildPlan(shown, model, version, answers, drills, through);
    const frozen: Outcomes = new Map();
    for (const [id, b] of plan.blocks) {
      if (displayed.blocks.get(id)?.key !== b.key) continue;
      const visible = view.blockState(b.specs) ?? readBlockPreview(qc, modelId, b.specs, scope);
      if (visible.status !== "pending") frozen.set(b.key, visible);
    }
    const owns = () => running.current?.controller === controller;
    const promise = (async (): Promise<RefreshReturn> => {
      let next: RefreshPublication;
      try {
        await qc.cancelQueries({ queryKey: reportPreviewKey(docId) });
        if (!owns()) throw new CommandError("superseded", "The report view changed");
        next = publish(
          plan,
          await api.runQueryBatch(
            modelId,
            {
              expectedModelVersion: version,
              specs: plan.specs,
              ...(reportId ? { reportId } : {}),
            },
            controller.signal,
          ),
        );
      } catch (error) {
        if (!owns()) throw new CommandError("superseded", "The report view changed");
        running.current = null;
        const modelChanged = error instanceof ApiError && error.code === "model_version_mismatch";
        flushSync(() => {
          setPending(null);
          setHeld({
            key: plan.key,
            frozen: new Map([...frozen].filter(([, outcome]) => outcome.status === "success")),
          });
          setFailure({
            key: modelChanged ? null : plan.key,
            text: batchError(error, plan, blockName),
          });
          if (modelChanged) setModelReload({ version, fetching: true });
        });
        if (modelChanged) {
          await qc.invalidateQueries({ queryKey: ["model", modelId], exact: true });
          flushSync(() => setModelReload({ version, fetching: false }));
        }
        throw error;
      }
      if (!owns()) throw new CommandError("superseded", "The report view changed");
      running.current = null;
      flushSync(() => {
        setPublication(next);
        setPending(null);
      });
      if (next.failedBlockIds.length === plan.blocks.size) {
        throw new CommandError("no_blocks_refreshed", "No blocks refreshed", {
          failedBlockIds: next.failedBlockIds,
        });
      }
      return next.failedBlockIds.length
        ? { refreshed: true, failedBlockIds: next.failedBlockIds }
        : { refreshed: true };
    })();
    running.current = { key: plan.key, controller, promise };
    flushSync(() => {
      flushPreview?.();
      setPending({ key: plan.key, frozen });
      setHeld(null);
      setFailure(null);
    });
    return promise;
  };

  const current = publication?.key === plan.key ? publication : null;
  const failed = current?.failedBlockIds.length ?? 0;
  const status: StatusItem = busy
    ? { tone: "busy", text: <span role="status">Refreshing data…</span> }
    : current
      ? {
          tone: failed ? "warn" : "ok",
          text: (
            <RefreshAge
              time={current.completedAt}
              failed={failed}
              allFailed={failed === plan.blocks.size}
            />
          ),
        }
      : { text: publication ? "Current view not refreshed" : "Not refreshed yet" };
  const command: Command = {
    id: "report.refresh",
    label: "Refresh Data",
    icon: RotateCw,
    disabled: busy
      ? "Refreshing data…"
      : reloading
        ? "Reloading the model…"
        : plan.specs.length
          ? null
          : "No blocks are ready to refresh",
    run: () => void run().catch(() => {}),
    keywords: "reload requery",
  };
  const errorTabs = useErrorTabs(
    plan,
    (specs) => view.blockState(specs) ?? readBlockPreview(qc, modelId, specs, scope),
  );
  return {
    run,
    view,
    errorTabs,
    status,
    command,
    canRefresh: plan.specs.length > 0,
    error: failure && (failure.key === null || failure.key === plan.key) ? failure.text : null,
  };
}

/** The tabs with a block whose data failed to load: refreshed, or when its tab was shown. */
function useErrorTabs(plan: Plan, read: (specs: BlockSpecs) => BlockState): ReadonlySet<string> {
  const qc = useQueryClient();
  const now = useRef(read);
  now.current = read;
  const subscribe = useCallback(
    (changed: () => void) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stop = qc.getQueryCache().subscribe(() => {
        timer ??= setTimeout(() => {
          timer = undefined;
          changed();
        }, 50);
      });
      return () => {
        clearTimeout(timer);
        stop();
      };
    },
    [qc],
  );
  const failing = useSyncExternalStore(subscribe, () =>
    JSON.stringify([
      ...new Set(
        [...plan.blocks.values()].flatMap((b) =>
          now.current(b.specs).status === "error" ? [b.block.tabId] : [],
        ),
      ),
    ]),
  );
  return useMemo(() => new Set<string>(JSON.parse(failing)), [failing]);
}

function RefreshAge({
  time,
  failed,
  allFailed,
}: {
  time: string;
  failed: number;
  allFailed: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  useLayoutEffect(() => {
    if (allFailed) return;
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [allFailed]);
  return (
    <span role="status" title={allFailed ? undefined : new Date(time).toLocaleString()}>
      {allFailed ? "No blocks refreshed" : `Last refresh ${timeAgo(time, now)}`}
      {failed > 0 && ` · ${failed} ${failed === 1 ? "block" : "blocks"} with errors`}
    </span>
  );
}

function batchError(error: unknown, plan: Plan, name: (block: Block) => string): string {
  if (!(error instanceof ApiError)) return "Couldn’t refresh report data. Try again.";
  if (error.code === "model_version_mismatch") {
    return "The model has changed. Review the updated fields, then try Refresh Data again.";
  }
  if (error.code === "batch_result_too_large") {
    const details = error.details as
      | {
          limitBytes?: number;
          largest?: { index: number }[];
        }
      | undefined;
    const indexes = new Set(details?.largest?.map(({ index }) => index));
    const largest = [...plan.blocks.values()]
      .filter((block) => block.parts.some(([, i]) => indexes.has(i)))
      .map(({ block }) => name(block));
    const limit = details?.limitBytes !== undefined ? ` of ${formatBytes(details.limitBytes)}` : "";
    const hint = largest.length ? ` Largest blocks: ${largest.join(", ")}.` : "";
    return `Refresh exceeded the combined result limit${limit}.${hint} Use filters or row limits to reduce the results.`;
  }
  return `Couldn’t refresh report data. ${error.message}`;
}
