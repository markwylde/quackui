import {
  type BlockInput,
  type BlockResults,
  blockNotices,
  blockTitle,
  buildBlock,
  columnsMaskedNotice,
  describeContext,
  type ExportBlock,
  type ExportDocument,
  ExportError,
  exportFileName,
  MEDIA_TYPES,
  rowsLimitedNotice,
  writeCsv,
  writeXlsx,
} from "@quackui/export";
import {
  applySelections,
  type BlockQueries,
  blockQueries,
  type DrillState,
  hasMasked,
  orderedBlocks,
  pivot,
  type Selections,
  type TabSections,
  tabSections,
} from "@quackui/report";
import {
  type DataBlock,
  type ExportFormat,
  type ExportNotice,
  isActiveRun,
  isDataBlock,
  type QueryResult,
  type QuerySpec,
  RENDER_PAYLOAD_MB,
  type RenderPayload,
  type ReportDefinition,
  ReportDefinitionReadSchema,
  type ReportExportRequestSchema,
  type ReportProblem,
  type ResolvedPeriodInfo,
  type RowScope,
  RUN_PARTS,
  type RunAnswers,
  type RunExportRequestSchema,
  type RunLabels,
  type RunPart,
  type RunStatus,
  type ShareView,
} from "@quackui/shared";
import type { SQL } from "bun";
import type { z } from "zod";
import { hiddenFieldProblems } from "../access/columns.ts";
import { type Actor, NONE, reportLevel, requireReport } from "../access/index.ts";
import { runDataChecker } from "../access/rows.ts";
import type { ExportConfig } from "../config.ts";
import { errors, HttpError, hasRole } from "../http.ts";
import { log } from "../log.ts";
import { Limiter, type Loaded, type QueryContext, type QueryService } from "../query/service.ts";
import { imageProblems, loadImages } from "../reports/images.ts";
import { measureKindsOf, reportProblems } from "../reports/routes.ts";
import { stillReadable } from "../runs/routes.ts";
import { answerProblem, runLabels } from "../runs/service.ts";
import { shareView } from "../share/view.ts";
import { parseJson } from "../sources/repo.ts";
import { httpRenderer, type PdfRenderer, tooLarge } from "./renderer.ts";

export type ExportFile = {
  bytes: Uint8Array;
  fileName: string;
  mediaType: string;
  notices: ExportNotice[];
};

/** A file and what it is of, as it was when the export read it. */
export type NamedExport = ExportFile & {
  report: { id: string; name: string };
  /** Made from a definition that isn't the saved one. */
  draft: boolean;
};

/** Payloads larger than this are refused before they reach the renderer. */
const MAX_RENDER_PAYLOAD_BYTES = RENDER_PAYLOAD_MB * 1024 * 1024;

const SHARE_CONCURRENCY = 2;
const SHARE_QUEUE = 8;

/** The section of a block's tab, and the tab's name when the report has more than one. */
function tabOf(def: ReportDefinition, block: DataBlock) {
  const tab = def.tabs.find((t) => t.id === block.tabId);
  return {
    ...(tab?.section ? { section: tab.section } : {}),
    ...(tab && def.tabs.length > 1 ? { tab: tab.name } : {}),
  };
}

type ParsedReportExport = z.output<typeof ReportExportRequestSchema>;
type ParsedRunExport = z.output<typeof RunExportRequestSchema>;

/** One block of an export: what was asked of it, and what came back. */
/** Results as the print layout reads them: no SQL or bound parameters leave the API. */
function forRenderer(results: BlockResults): BlockResults {
  return Object.fromEntries(
    Object.entries(results).map(([part, r]) => [part, r && { ...r, sql: "", params: [] }]),
  ) as BlockResults;
}

/** Runs a Postgres query, cancelling it when the export is cancelled or runs out of time. */
async function cancellable<T>(query: PromiseLike<T> & { cancel(): unknown }, signal: AbortSignal) {
  const stop = () => query.cancel();
  if (signal.aborted) stop();
  signal.addEventListener("abort", stop, { once: true });
  try {
    signal.throwIfAborted();
    return await query;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export type Planned = {
  block: DataBlock;
  /** The block as drawn (after drill). */
  effective: DataBlock;
  index: number;
  input: BlockInput;
};

const mapFailure = (err: unknown, timedOut: boolean): unknown => {
  if (timedOut || (err instanceof HttpError && err.code === "query_timeout"))
    return new HttpError(504, "export_timeout", "The export took too long and was stopped");
  if (err instanceof HttpError && err.code === "batch_result_too_large")
    return new HttpError(
      413,
      "export_too_large",
      "The report's results are too large to export together; add filters or export one block",
      err.details,
    );
  if (err instanceof ExportError)
    return new HttpError(
      err.code === "export_too_large" ? 413 : 422,
      err.code,
      err.message,
      err.details,
    );
  return err;
};

const scopeNotice = (scope: RowScope | undefined): ExportNotice[] =>
  scope === "limited" || scope === "none" ? [rowsLimitedNotice] : [];

const maskNotice = (inputs: BlockInput[]): ExportNotice[] =>
  hasMasked(inputs.flatMap((i) => (i.status === "ok" ? Object.values(i.results) : [])))
    ? [columnsMaskedNotice]
    : [];

const periodKey = (p: { field: string; period: string }) => JSON.stringify([p.field, p.period]);

function uniquePeriods(results: (QueryResult | undefined)[]): ResolvedPeriodInfo[] {
  const seen = new Map<string, ResolvedPeriodInfo>();
  for (const r of results)
    for (const p of r?.resolvedPeriods ?? [])
      if (!seen.has(periodKey(p))) seen.set(periodKey(p), p);
  return [...seen.values()];
}

/** Notice when the file's period dates differ from those the requester's screen shows. */
function periodsNotice(
  file: ResolvedPeriodInfo[],
  screen: ResolvedPeriodInfo[] | undefined,
  label: (id: string) => string,
): ExportNotice[] {
  if (!screen) return [];
  const shown = new Map(screen.map((p) => [periodKey(p), p]));
  const changed = file.filter((p) => {
    const s = shown.get(periodKey(p));
    return s && (s.start !== p.start || s.end !== p.end || s.timeZone !== p.timeZone);
  });
  if (!changed.length) return [];
  return [
    {
      code: "periods_differ",
      message: `The dates have moved on since the report was shown; the file uses ${changed
        .map((p) => `${label(p.field)} ${p.start} to ${p.end} (${p.timeZone})`)
        .join(", ")}`,
    },
  ];
}

function labelledPeriods(periods: ResolvedPeriodInfo[], labels: RunLabels): ResolvedPeriodInfo[] {
  return periods.map((p) => ({ ...p, field: labels.fields[p.field] ?? p.field }));
}

/** Why a block's queries can't run, in words. */
function notRunnable(q: Exclude<BlockQueries, { kind: "ready" }>, labels: RunLabels): string {
  if (q.kind === "incomplete") return `Not set up: it needs ${q.needs.join(" and ")}`;
  if (q.kind === "waiting")
    return `Waiting for ${q.prompts.map((p) => `"${labels.prompts[p] ?? p}"`).join(" and ")} to be answered`;
  return q.message;
}

export class ExportService {
  readonly limiter: Limiter;
  /** Views of share links, apart from exports. */
  readonly shares = new Limiter(SHARE_CONCURRENCY, SHARE_QUEUE);
  /** Embedded views (embed-reports D7), apart from share links and exports. */
  readonly embeds = new Limiter(SHARE_CONCURRENCY, SHARE_QUEUE);
  private readonly render: PdfRenderer;

  constructor(
    private readonly sql: SQL,
    private readonly config: ExportConfig,
    private readonly queries: QueryService,
    render?: PdfRenderer,
  ) {
    this.limiter = new Limiter(config.concurrency, config.queue);
    this.render = render ?? httpRenderer(config);
  }

  /** Holds an export slot for `fn`, under the export time limit and the client's signal. */
  private async slot<T>(
    limiter: Limiter,
    client: AbortSignal | undefined,
    fn: (signal: AbortSignal, remainingMs: () => number) => Promise<T>,
  ): Promise<T> {
    const started = performance.now();
    const remainingMs = () => this.config.timeoutMs - (performance.now() - started);
    let release: () => void;
    try {
      release = await limiter.acquire(client, this.config.timeoutMs);
    } catch (err) {
      if (err instanceof HttpError && err.code === "busy")
        throw new HttpError(503, "export_busy", "Too many exports are running; try again shortly");
      throw mapFailure(err, false);
    }
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort("timeout"), Math.max(0, remainingMs()));
    const signal = client ? AbortSignal.any([client, deadline.signal]) : deadline.signal;
    try {
      return await fn(signal, remainingMs);
    } catch (err) {
      if (client?.aborted) throw new HttpError(499, "cancelled", "The request was cancelled");
      throw mapFailure(err, deadline.signal.aborted);
    } finally {
      clearTimeout(timer);
      release();
    }
  }

  /** Export from the live report: the caller's access, fresh data, one batch (design D4). */
  async fromReport(
    actor: Actor,
    reportId: string,
    request: ParsedReportExport,
    client?: AbortSignal,
  ): Promise<NamedExport> {
    await requireReport(this.sql, actor, reportId, "view");
    const [row]: { name: string; model_id: string; definition: unknown }[] = await this.sql`
      SELECT name::text AS name, model_id, definition FROM reports WHERE id = ${reportId}`;
    if (!row) throw errors.notFound("Report not found");
    const saved = ReportDefinitionReadSchema.parse(parseJson(row.definition));
    let def: ReportDefinition = saved;
    const draft =
      !!request.definition && JSON.stringify(request.definition) !== JSON.stringify(saved);
    if (draft && request.definition) {
      if (!hasRole(actor, "editor"))
        throw errors.forbidden("Only people who can edit this report can export unsaved changes");
      await requireReport(
        this.sql,
        actor,
        reportId,
        "edit",
        "Only people who can edit this report can export unsaved changes",
      );
      def = request.definition;
    }
    const target = request.blockId ? def.blocks.find((b) => b.id === request.blockId) : null;
    if (request.blockId && !target) throw errors.notFound("Block not found");
    if (target && !isDataBlock(target))
      throw new HttpError(
        422,
        "block_not_exportable",
        "Text and image blocks have no data to export",
      );
    const answers = request.answers as RunAnswers;
    const drill = request.drill as Record<string, DrillState | null>;
    // The viewer's cross-filter selections, as on screen; only sending blocks' count.
    const shown = applySelections(def, request.selections as Selections);

    const file = await this.slot(this.limiter, client, async (signal, remainingMs) => {
      const badImages = draft ? await imageProblems(this.sql, reportId, def) : [];
      const { loaded, planned, labels, completedAt } = await this.compute(
        actor,
        {
          modelId: row.model_id,
          def: shown,
          target,
          answers,
          drill,
          context: { origin: "export", reportId },
        },
        { signal, remainingMs },
        (loaded) => {
          if (!draft) return;
          // Fields hidden from the caller that the saved report has are their own blocks' errors.
          const hidden = hiddenFieldProblems(def, saved, loaded.full, loaded.rows.columns);
          if (hidden.length)
            throw new HttpError(400, "invalid_report", "The report doesn't fit its model", {
              problems: hidden,
            });
          const problems: ReportProblem[] = reportProblems(
            def,
            loaded.full,
            measureKindsOf(loaded.full, (alias) => loaded.catalogs[alias]?.catalog),
          );
          problems.push(...badImages);
          if (problems.length)
            throw new HttpError(400, "invalid_report", "The report doesn't fit its model", {
              problems,
            });
        },
      );
      const blocks = planned.map((p) =>
        buildBlock(p.effective, p.index, p.input, tabOf(def, p.block)),
      );
      const all = planned.flatMap((p) =>
        p.input.status === "ok" ? Object.values(p.input.results) : [],
      );
      const periods = uniquePeriods(all);
      const scope = loaded.rows.restricted ? loaded.rows.scope : undefined;
      const titles = new Map(def.blocks.map((b, i) => [b.id, blockTitle(b, i)]));
      const doc: ExportDocument = {
        title: row.name,
        source: "live",
        producedAt: completedAt,
        facts: describeContext(def, answers, labels, {
          // Only the drill of blocks in this file.
          drill: Object.fromEntries(
            planned.flatMap((p) => {
              const state = drill[p.block.id];
              return state ? [[p.block.id, state] as const] : [];
            }),
          ),
          selections: request.selections as Selections,
          blockTitle: (id) => titles.get(id) ?? id,
        }),
        periods: labelledPeriods(periods, labels),
        ...(scope ? { rowScope: scope } : {}),
        blocks,
      };
      const extra = [
        ...scopeNotice(scope),
        ...maskNotice(planned.map((p) => p.input)),
        ...periodsNotice(periods, request.screenPeriods, (id) => labels.fields[id] ?? id),
      ];
      return this.produce(doc, request.format, request.blockId, extra, {
        signal,
        remainingMs,
        reportId,
        definition: {
          ...def,
          blocks: def.blocks.map((b) => planned.find((p) => p.block.id === b.id)?.effective ?? b),
        },
        inputs: new Map(planned.map((p) => [p.block.id, p.input])),
        labels,
      });
    });
    return { ...file, report: { id: reportId, name: row.name }, draft };
  }

  /** A live report's blocks with data, all from one batch. `check` refuses a bad definition. */
  private async compute(
    actor: Actor,
    what: {
      modelId: string;
      def: ReportDefinition;
      target: DataBlock | null | undefined;
      answers: RunAnswers;
      drill: Record<string, DrillState | null>;
      context: QueryContext;
    },
    time: { signal: AbortSignal; remainingMs: () => number },
    check?: (loaded: Loaded) => void,
  ): Promise<{ loaded: Loaded; planned: Planned[]; labels: RunLabels; completedAt: string }> {
    const { def, target, answers, drill } = what;
    const planned: Planned[] = [];
    /** Each ready block's parts and their positions in the batch. */
    const positions = new Map<string, [RunPart, number][]>();
    let labels: RunLabels = { fields: {}, prompts: {} };
    const plan = (loaded: Loaded): QuerySpec[] => {
      check?.(loaded);
      const problem = answerProblem(def, loaded.definition, answers);
      if (problem?.code === "invalid_answer")
        throw new HttpError(400, problem.code, problem.message);
      labels = runLabels(def, loaded.definition);
      const specs: QuerySpec[] = [];
      for (const block of orderedBlocks(def)) {
        if (!isDataBlock(block)) continue;
        if (target && block.id !== target.id) continue;
        const index = def.blocks.indexOf(block);
        const q = blockQueries(block, def, loaded.definition, {
          answers,
          drill: drill[block.id] ?? null,
        });
        if (q.kind !== "ready") {
          planned.push({
            block,
            effective: q.block,
            index,
            input: { status: "unavailable", message: notRunnable(q, labels) },
          });
          continue;
        }
        const parts: [RunPart, number][] = [];
        for (const part of RUN_PARTS) {
          const spec = q.specs[part];
          if (!spec) continue;
          parts.push([part, specs.length]);
          specs.push(spec);
        }
        positions.set(block.id, parts);
        planned.push({ block, effective: q.block, index, input: { status: "ok", results: {} } });
      }
      return specs;
    };
    const { loaded, outcomes, completedAt } = await this.queries.pinnedBatch(
      actor,
      what.modelId,
      plan,
      { client: time.signal, timeoutMs: Math.max(1, time.remainingMs()), context: what.context },
    );
    for (const p of planned) {
      const parts = positions.get(p.block.id);
      if (!parts) continue;
      const results: Partial<Record<RunPart, QueryResult>> = {};
      let failure: string | null = null;
      for (const [part, i] of parts) {
        const outcome = outcomes[i];
        if (!outcome) continue;
        if ("error" in outcome) failure ??= outcome.error.message;
        else results[part] = outcome.result;
      }
      p.input = failure ? { status: "error", message: failure } : { status: "ok", results };
    }
    return { loaded, planned, labels, completedAt };
  }

  /**
   * What a share link's viewer sees of a report (expiring-share-links D6). The caller has checked
   * that the link works; `viewer` limits rows, columns and model use. It has its own slots, so
   * links can't take those of exports.
   */
  async fromShare(
    viewer: Actor,
    report: { id: string; name: string; modelId: string; definition: ReportDefinition },
    answers: RunAnswers,
    client?: AbortSignal,
    pool: "share" | "embed" = "share",
  ): Promise<{ view: ShareView; accessKey: string }> {
    const limiter = pool === "embed" ? this.embeds : this.shares;
    return this.slot(limiter, client, async (signal, remainingMs) => {
      const def = report.definition;
      const { loaded, planned, labels, completedAt } = await this.compute(
        viewer,
        {
          modelId: report.modelId,
          def,
          target: null,
          answers,
          drill: {},
          context: { origin: pool, reportId: report.id },
        },
        { signal, remainingMs },
      );
      const view = shareView({
        title: report.name,
        def,
        loaded,
        planned,
        labels,
        answers,
        producedAt: completedAt,
        maxRows: this.config.pdfMaxRows,
        assets: await loadImages(this.sql, report.id, def),
      });
      if (remainingMs() <= 0 || signal.aborted)
        throw new HttpError(504, "export_timeout", "The report took too long");
      if (Buffer.byteLength(JSON.stringify(view)) > MAX_RENDER_PAYLOAD_BYTES)
        throw new HttpError(413, "share_too_large", "The report is too large to show");
      return { view, accessKey: loaded.rows.accessKey };
    });
  }

  /**
   * Export a finished run from its stored results, without running a query (design D5). The
   * principal is explicit so delivery can call this without a request.
   */
  async fromRun(
    principal: Actor,
    runId: string,
    request: ParsedRunExport,
    client?: AbortSignal,
  ): Promise<NamedExport> {
    const [run]: {
      id: string;
      report_id: string;
      model_id: string;
      access_key: string | null;
      status: RunStatus;
      report_name: string;
      definition: unknown;
      answers: unknown;
      labels: unknown;
      finished_at: Date | null;
      resolved_periods: unknown;
    }[] = await this.sql`
      SELECT id, report_id, model_id, access_key, status, report_name, definition, answers,
        labels, finished_at, resolved_periods
      FROM report_runs WHERE id = ${runId}`;
    if (!run || (await reportLevel(this.sql, principal, run.report_id)) === NONE)
      throw errors.notFound("Run not found");
    const check = runDataChecker(this.sql, principal);
    if (!(await check(run))) throw errors.forbidden("You can't read this run's results");
    if (isActiveRun(run.status))
      throw new HttpError(409, "run_active", "The run hasn't finished yet; export it when it has");
    const def = ReportDefinitionReadSchema.parse(parseJson(run.definition));
    const target = request.blockId ? def.blocks.find((b) => b.id === request.blockId) : null;
    if (request.blockId && !target) throw errors.notFound("Block not found");
    if (target && !isDataBlock(target))
      throw new HttpError(
        422,
        "block_not_exportable",
        "Text and image blocks have no data to export",
      );

    const file = await this.slot(this.limiter, client, async (signal, remainingMs) => {
      // Access may have changed while this export waited for a slot.
      if (!(await runDataChecker(this.sql, principal)(run)))
        throw errors.forbidden("You can't read this run's results");
      const rows: {
        block_id: string;
        part: RunPart;
        status: "running" | "ok" | "error" | "cancelled";
        result: unknown;
        result_omitted: boolean;
        error: string | null;
      }[] = await cancellable(
        this.sql`
        SELECT block_id, part, status, result, result_omitted, error FROM run_queries
        WHERE run_id = ${runId} ${target ? this.sql`AND block_id = ${target.id}` : this.sql``}
        ORDER BY seq`,
        signal,
      );
      if (!(await stillReadable(this.sql, check, run)))
        throw errors.forbidden("You can't read this run's results");
      signal.throwIfAborted();
      const labels = (parseJson<RunLabels>(run.labels) ?? { fields: {}, prompts: {} }) as RunLabels;
      const answers = (parseJson<RunAnswers>(run.answers) ?? {}) as RunAnswers;
      const planned: Planned[] = [];
      for (const block of orderedBlocks(def)) {
        if (!isDataBlock(block)) continue;
        if (target && block.id !== target.id) continue;
        const index = def.blocks.indexOf(block);
        const mine = rows.filter((r) => r.block_id === block.id);
        let input: BlockInput;
        if (!mine.length) input = { status: "unavailable", message: "This block wasn't run" };
        else if (mine.some((r) => r.status === "error"))
          input = {
            status: "error",
            message: mine.find((r) => r.status === "error")?.error ?? "The block failed",
          };
        else if (mine.some((r) => r.status !== "ok"))
          input = { status: "error", message: "The block didn't finish" };
        else if (mine.some((r) => r.result_omitted || r.result === null))
          input = {
            status: "omitted",
            message: "Its rows were not kept, to keep the run within its size limit",
          };
        else
          input = {
            status: "ok",
            results: Object.fromEntries(
              mine.map((r) => [r.part, parseJson<QueryResult>(r.result) as QueryResult]),
            ),
          };
        planned.push({ block, effective: block, index, input });
      }
      const blocks = planned.map((p) => buildBlock(p.block, p.index, p.input, tabOf(def, p.block)));
      const first = planned.find((p) => p.input.status === "ok")?.input;
      const scope =
        first?.status === "ok"
          ? Object.values(first.results).find((r) => r?.rowScope)?.rowScope
          : undefined;
      const periods = (parseJson<ResolvedPeriodInfo[]>(run.resolved_periods) ??
        []) as ResolvedPeriodInfo[];
      const doc: ExportDocument = {
        title: run.report_name,
        source: "run",
        producedAt: (run.finished_at ?? new Date()).toISOString(),
        facts: describeContext(def, answers, labels),
        periods: labelledPeriods(periods, labels),
        ...(scope ? { rowScope: scope } : {}),
        blocks,
      };
      const extra = [...scopeNotice(scope), ...maskNotice(planned.map((p) => p.input))];
      return this.produce(doc, request.format, request.blockId, extra, {
        signal,
        remainingMs,
        reportId: run.report_id,
        definition: def,
        inputs: new Map(planned.map((p) => [p.block.id, p.input])),
        labels,
      });
    });
    return { ...file, report: { id: run.report_id, name: run.report_name }, draft: false };
  }

  /** Writes the file of a shaped document in one format. */
  private async produce(
    doc: ExportDocument,
    format: ExportFormat,
    blockId: string | undefined,
    extra: ExportNotice[],
    ctx: {
      signal: AbortSignal;
      remainingMs: () => number;
      reportId: string;
      definition: ReportDefinition;
      inputs: Map<string, BlockInput>;
      labels: RunLabels;
    },
  ): Promise<ExportFile> {
    const maxBytes = this.config.maxBytes;
    const one = blockId ? doc.blocks.find((b) => b.id === blockId) : undefined;
    if (one && one.status !== "ok")
      throw new HttpError(
        422,
        "block_not_exportable",
        `"${one.title}": ${one.message ?? "no data"}`,
        {
          reason: one.status,
        },
      );
    const withData = doc.blocks.filter((b) => b.status === "ok");
    // A PDF of a report that is only text and images is worth having.
    const contentOnly =
      format === "pdf" && !blockId && !doc.blocks.length && ctx.definition.blocks.length > 0;
    if (!withData.length && !contentOnly)
      throw new HttpError(422, "nothing_to_export", "No block of this report has data to export", {
        blocks: blockNotices(doc),
      });
    const notices = [...blockNotices(doc), ...extra];
    const name = (incomplete = false) =>
      exportFileName(doc.title, format, { ...(one ? { block: one.title } : {}), incomplete });

    if (format === "csv") {
      const block = one as ExportBlock;
      const bytes = new TextEncoder().encode(
        writeCsv(block.table as NonNullable<ExportBlock["table"]>),
      );
      if (bytes.byteLength > maxBytes) throw tooLarge(maxBytes);
      return {
        bytes,
        fileName: name(block.notices.length > 0),
        mediaType: MEDIA_TYPES.csv,
        notices,
      };
    }
    if (format === "xlsx") {
      const out = await writeXlsx(doc, { maxBytes, signal: ctx.signal });
      return {
        bytes: out.bytes,
        fileName: name(),
        mediaType: MEDIA_TYPES.xlsx,
        notices: [...notices, ...out.notices],
      };
    }
    // A sectioned block's row limit applies to each section, like the block's own Max rows.
    const sectioned = new Map<string, TabSections>();
    for (const tab of ctx.definition.tabs) {
      if (!tab.section) continue;
      const data = ctx.definition.blocks.flatMap((block) => {
        const input = ctx.inputs.get(block.id);
        return isDataBlock(block) && block.tabId === tab.id && input?.status === "ok"
          ? [{ block, results: input.results }]
          : [];
      });
      const sections = tabSections(tab.section, data);
      for (const { block } of data) sectioned.set(block.id, sections);
    }
    const max = this.config.pdfMaxRows;
    const pdfNotices: ExportNotice[] = withData.flatMap((b) => {
      const sections = sectioned.get(b.id);
      const block = ctx.definition.blocks.find((x) => x.id === b.id);
      if (sections && block && isDataBlock(block)) {
        if (block.type === "chart" || block.type === "kpi") return [];
        const cut = sections.values.filter((value) => {
          const part = sections.results(b.id, value);
          if (!part?.main) return false;
          const rows =
            block.type === "crosstab"
              ? pivot(block, { ...part, main: part.main }).rowKeys.length
              : part.main.rows.length;
          return rows > max;
        }).length;
        return cut
          ? [
              {
                code: "pdf_row_limit" as const,
                blockId: b.id,
                message: `"${b.title}" shows the first ${max.toLocaleString("en-US")} rows of ${cut} of its sections in the PDF`,
              },
            ]
          : [];
      }
      const rows = (b.table?.rows.length ?? 0) - (b.table?.footerRows ?? 0);
      if (b.type === "chart" || b.type === "kpi" || rows <= this.config.pdfMaxRows) return [];
      return [
        {
          code: "pdf_row_limit" as const,
          blockId: b.id,
          message: `"${b.title}" shows the first ${this.config.pdfMaxRows.toLocaleString("en-US")} of ${rows.toLocaleString("en-US")} rows in the PDF`,
        },
      ];
    });
    const pdfSections = ctx.definition.tabs.flatMap((tab) => {
      const on = ctx.definition.blocks.find((b) => b.tabId === tab.id && sectioned.has(b.id));
      const sections = on && sectioned.get(on.id);
      if (!sections) return [];
      const { values, total } = sections;
      return total > values.length ? [{ tab, shown: values.length, total }] : [];
    });
    for (const { tab, shown, total } of pdfSections)
      pdfNotices.push({
        code: "sections_limited",
        message: `"${tab.name}" shows the first ${shown} of ${total.toLocaleString("en-US")} sections in the PDF`,
      });
    const payload: RenderPayload = {
      title: doc.title,
      source: doc.source,
      producedAt: doc.producedAt,
      facts: doc.facts,
      periods: doc.periods,
      notices: [...notices, ...pdfNotices],
      ...(doc.rowScope ? { rowScope: doc.rowScope } : {}),
      definition: ctx.definition,
      blocks: Object.fromEntries(
        [...ctx.inputs].map(([id, input]) => [
          id,
          input.status === "ok"
            ? { status: "ok" as const, results: forRenderer(input.results) }
            : {
                status: "unavailable" as const,
                message: input.message,
                ...(input.status === "omitted" ? { omitted: true } : {}),
              },
        ]),
      ),
      labels: ctx.labels.fields,
      maxRows: this.config.pdfMaxRows,
      // Only the images this report or run uses, loaded after its access was checked.
      assets: await loadImages(this.sql, ctx.reportId, ctx.definition),
    };
    if (Buffer.byteLength(JSON.stringify(payload)) > MAX_RENDER_PAYLOAD_BYTES)
      throw new HttpError(413, "export_too_large", "The report is too large to draw as a PDF");
    ctx.signal.throwIfAborted();
    const started = performance.now();
    const bytes = await this.render(payload, {
      signal: ctx.signal,
      timeoutMs: Math.max(1000, ctx.remainingMs()),
    });
    log.debug("pdf rendered", { ms: Math.round(performance.now() - started), bytes: bytes.length });
    return {
      bytes,
      fileName: name(),
      mediaType: MEDIA_TYPES.pdf,
      notices: [...notices, ...pdfNotices],
    };
  }
}
