/**
 * Ask your data (ask-your-data D3): a question → the provider's plan → a validated, compiled,
 * one-block report as the asker sees the model. Only what `askCatalog` renders reaches the provider.
 */
import {
  askCatalog,
  askModel,
  blockQueries,
  describePlan,
  type PlanCalculation,
  planToDefinition,
  repairText,
} from "@quackui/report";
import {
  ASK_ERRORS,
  ASK_RATE_LIMIT,
  ASK_RATE_WINDOW_MS,
  type AskOutcome,
  type AskPlan,
  type AskResponse,
  isDataBlock,
  MAX_ASK_ATTEMPTS,
  MAX_ASK_CALCULATIONS,
  type ReportProblem,
} from "@quackui/shared";
import type { SQL } from "bun";
import { type Actor, requireModel } from "../access/index.ts";
import { recordAuditQuietly } from "../audit/record.ts";
import type { Ctx } from "../http.ts";
import { HttpError } from "../http.ts";
import type { QueryService } from "../query/service.ts";
import { measureKindsOf } from "../reports/routes.ts";
import { type AskProvider, type ChatMessage, ProviderError } from "./provider.ts";

/** Per-user sliding window. Per API instance: the deployment runs one. */
export class AskRateLimit {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly limit = ASK_RATE_LIMIT,
    private readonly windowMs = ASK_RATE_WINDOW_MS,
    private readonly now: () => number = Date.now,
  ) {}

  /** Counts a question; returns seconds to wait when over the limit (nothing is counted then). */
  take(userId: string): number | null {
    const now = this.now();
    const recent = (this.hits.get(userId) ?? []).filter((t) => t > now - this.windowMs);
    // Drop stale users now and then so the map doesn't grow without bound.
    if (this.hits.size > 1000)
      for (const [id, times] of this.hits)
        if (!times.some((t) => t > now - this.windowMs)) this.hits.delete(id);
    if (recent.length >= this.limit) {
      this.hits.set(userId, recent);
      return Math.max(1, Math.ceil(((recent[0] as number) + this.windowMs - now) / 1000));
    }
    recent.push(now);
    this.hits.set(userId, recent);
    return null;
  }
}

const SYSTEM = `You turn a business question into a plan for one report block over a semantic model in QuackUI, a report builder. You never see data, only the model's fields.

Answer with a plan object:
- answerable: false (with a short reason) when the model has no fields that can answer the question; otherwise true.
- title: a short report title. explanation: one sentence on what the block shows.
- visual: "table" (rows = dimensions, measures shown as columns), "chart" (chart: column, bar, line or pie; rows = exactly one category dimension; columns = at most one series dimension; measures = values), "crosstab" (rows and columns = dimensions, measures = values) or "kpi" (exactly one measure, no rows, columns or limit).
- rows, columns, measures, filters, sort and calculations name fields by their exact id from the field list, or a calculation of this plan as "calc:<key>".
- filters: { field, op, values }. ops: eq, ne, in, not_in, lt, lte, gt, gte, between (two values), contains, starts_with (text; set ignoreCase true to ignore letter case), is_null, not_null (no values), in_period (date fields; one value: today, yesterday, this:<unit>, previous:<unit>, todate:<unit>, last:<n>:<unit> with unit day, week, month, quarter or year, or range:YYYY-MM-DD:YYYY-MM-DD). Dates are YYYY-MM-DD. Filter on dimensions or measures; only use filter values the question states.
- sort: { field, dir: "asc" | "desc" } on fields the block shows. limit: optional row limit (e.g. top 10).
- calculations: at most ${MAX_ASK_CALCULATIONS}, only when no field answers directly. { key (lower-case letters, digits, _), label, role: "dimension" | "measure", formula }. Formulas reference fields as [field id]. They support + - * /, comparisons, and, or, not, if, coalesce, nullif, is_null, abs, round, floor, ceil, concat, upper, lower, trim, length, substring, contains, replace, left, right, year, quarter, month, day, days_between, date_trunc, date_add, weekday, iso_week, iso_year, and in measures running_total, rank, percent_of_total, previous, year_ago.
Prefer existing measures over calculations, and fields from tables that join together. Use only ids in the field list.`;

const fixedCompileProblem = (): ReportProblem => ({
  code: "not_queryable",
  message: "These fields can't be queried together; choose fields from tables that join",
});

export class AskService {
  readonly rate: AskRateLimit;
  constructor(
    private readonly sql: SQL,
    private readonly provider: AskProvider | null,
    private readonly queries: QueryService,
    rate?: AskRateLimit,
    private readonly today: () => string = () => new Date().toISOString().slice(0, 10),
  ) {
    this.rate = rate ?? new AskRateLimit();
  }

  get available(): boolean {
    return this.provider !== null;
  }

  async ask(ctx: Ctx, modelId: string, question: string): Promise<AskResponse> {
    const actor = ctx.user as Actor;
    const signal = ctx.req.signal;
    // Model access first, so a hidden model looks the same whether or not asking is set up.
    await requireModel(this.sql, actor, modelId);
    const provider = this.provider;
    if (!provider)
      throw new HttpError(503, ASK_ERRORS.unavailable, "Ask your data isn't set up on this server");
    // 409s before any provider call: an unrunnable model never spends a question.
    const loaded = await this.queries.load(actor, modelId, undefined, signal);
    const wait = this.rate.take(actor.id);
    if (wait !== null) {
      ctx.headers.set("retry-after", String(wait));
      throw new HttpError(
        429,
        "rate_limited",
        "Too many questions; wait a few minutes and ask again",
      );
    }
    const [m]: { name: string; description: string | null }[] = await this.sql`
      SELECT name, description FROM models WHERE id = ${modelId}`;
    const model = askModel(loaded.definition, loaded.masked);
    const kinds = measureKindsOf(model, (alias) => loaded.catalogs[alias]?.catalog);
    const full = loaded.full;
    const reservedLabels = [
      ...full.dimensions.map((d) => d.label),
      ...full.measures.map((x) => x.label),
      ...(full.calculations ?? []).map((c) => c.label),
    ];
    const catalog = askCatalog(model, {
      name: m?.name ?? "Model",
      description: m?.description,
      kinds,
    });
    const messages: ChatMessage[] = [
      { role: "user", content: `${catalog}\n\nToday is ${this.today()}.\n\nQuestion: ${question}` },
    ];

    let attempts = 0;
    const finish = (outcome: AskOutcome) =>
      recordAuditQuietly(() =>
        ctx.audit(this.sql, {
          action: "report.ask",
          outcome: outcome === "answered" ? "success" : "failure",
          target: { type: "model", id: modelId, name: m?.name ?? null },
          details: { outcome, attempts },
        }),
      );

    let problems: ReportProblem[] = [];
    try {
      while (attempts < MAX_ASK_ATTEMPTS) {
        attempts++;
        const plan = await provider.plan({ system: SYSTEM, messages }, signal);
        if (!plan.answerable) {
          await finish("unanswerable");
          throw new HttpError(
            422,
            ASK_ERRORS.unanswerable,
            plan.reason?.trim() || "This model can't answer that question",
          );
        }
        const result = planToDefinition(plan, model, { reservedLabels, kinds });
        problems = result.problems.length
          ? result.problems
          : this.compileProblems(loaded, result.definition, model);
        if (!problems.length) {
          await finish("answered");
          return {
            definition: result.definition,
            modelVersion: loaded.version,
            title: plan.title.trim() || "Answer",
            explanation: plan.explanation.trim(),
            interpretation: describePlan(result.definition, model, kinds),
            attempts,
          };
        }
        messages.push(
          { role: "assistant", content: JSON.stringify(plan) },
          { role: "user", content: repairRequest(problems, result.calculations) },
        );
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (signal.aborted) {
        await finish("cancelled");
        // The client has gone; a quiet status rather than an unhandled error.
        throw new HttpError(499, "cancelled", "The question was cancelled");
      }
      if (err instanceof ProviderError) {
        await finish("failed");
        throw new HttpError(502, ASK_ERRORS.failed, err.message);
      }
      await finish("failed");
      throw err;
    }
    await finish("invalid");
    throw new HttpError(
      422,
      ASK_ERRORS.invalid,
      "Couldn't turn that question into a valid report; try rephrasing it",
      { problems },
    );
  }

  /** Compiles every query of the answer as the asker; any refusal becomes one fixed problem. */
  private compileProblems(
    loaded: Awaited<ReturnType<QueryService["load"]>>,
    definition: AskResponse["definition"],
    model: Parameters<typeof blockQueries>[2],
  ): ReportProblem[] {
    const block = definition.blocks.find(isDataBlock);
    if (!block) return [fixedCompileProblem()];
    const q = blockQueries(block, definition, model);
    if (q.kind !== "ready") return [fixedCompileProblem()];
    try {
      for (const spec of Object.values(q.specs)) if (spec) this.queries.compile(loaded, spec);
    } catch (err) {
      if (err instanceof HttpError) return [fixedCompileProblem()];
      throw err;
    }
    return [];
  }
}

function repairRequest(problems: ReportProblem[], calculations: PlanCalculation[]): string {
  return `That plan has problems:\n${repairText(problems, calculations)}\n\nAnswer with a corrected plan, using only ids from the field list.`;
}
