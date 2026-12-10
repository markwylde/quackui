import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { AskPlan, ModelDefinition } from "@quackui/shared";
import type { AskProvider, PlanRequest } from "../src/ask/provider.ts";
import { ProviderError } from "../src/ask/provider.ts";
import { AskRateLimit } from "../src/ask/service.ts";
import { HttpError } from "../src/http.ts";
import { WRITE } from "./delivery-fixture.ts";
import {
  everyoneId,
  makeDb,
  reviewAll,
  type SourcesApp,
  sharedFolder,
  sourceByPath,
  startSourcesApp,
} from "./fixtures.ts";
import { hasDb, readJson, settlePasswords } from "./harness.ts";

const D = (t: string, c: string) => `d:hr.main.${t}.${c}`;
const team = D("people", "team");
const email = D("people", "email");
const salary = "m:hr.main.pay.salary.sum";
const days = "m:hr.main.pay.days.sum";
// biome-ignore lint/suspicious/noExplicitAny: test JSON
type Any = any;
type U = { id: string; cookie: string };

const plan = (over: Partial<AskPlan> = {}): AskPlan => ({
  answerable: true,
  title: "Salary by team",
  explanation: "Total salary for each team.",
  visual: "chart",
  chart: "column",
  rows: [team],
  columns: [],
  measures: [salary],
  filters: [],
  sort: [],
  calculations: [],
  ...over,
});

/** Answers with queued plans (or errors) and records every request. */
class FakeProvider implements AskProvider {
  queue: (AskPlan | Error | ((signal: AbortSignal) => Promise<AskPlan>))[] = [];
  requests: PlanRequest[] = [];
  async plan(request: PlanRequest, signal: AbortSignal): Promise<AskPlan> {
    this.requests.push(structuredClone(request));
    const next = this.queue.shift();
    if (!next) throw new Error("no plan queued");
    if (next instanceof Error) throw next;
    if (typeof next === "function") return next(signal);
    return next;
  }
  text(i = 0) {
    const r = this.requests[i];
    return r ? `${r.system}\n${r.messages.map((m) => m.content).join("\n")}` : "";
  }
}

describe.skipIf(!hasDb)("ask your data", () => {
  let app: SourcesApp;
  let source: string;
  let model: string;
  let hr: string;
  let everyone: string;
  let boss: U; // editor in HR: sees everything
  let staff: U; // editor outside HR
  let viewer: U;
  const provider = new FakeProvider();
  const rate = new AskRateLimit(20, 600_000);

  const req = (path: string, init: RequestInit & { json?: unknown; cookie?: string } = {}) =>
    app.req(path, init);
  const ask = (u: { cookie: string }, question: string, id = model) =>
    req(`/api/models/${id}/ask`, { json: { question }, cookie: u.cookie });
  async function user(role: "admin" | "editor" | "viewer"): Promise<U> {
    const mail = `${role}-${crypto.randomUUID().slice(0, 8)}@x.io`;
    const r = await req("/api/users", {
      json: { email: mail, displayName: mail, role, password: "password-123" },
      cookie: app.admin,
    });
    const { user: u } = await readJson(r);
    await settlePasswords(app.sql);
    return { id: u.id, cookie: (await app.login(mail, "password-123")).cookie ?? "" };
  }
  const protect = (table: string, column: string, grants: Record<string, string> | null) =>
    req(`/api/sources/${source}/column-security`, {
      method: "PUT",
      json: {
        schema: "main",
        table,
        column,
        grants: grants && Object.entries(grants).map(([groupId, level]) => ({ groupId, level })),
      },
      cookie: app.admin,
    });
  const audits = async () =>
    (await app.sql`SELECT outcome, details FROM audit_log WHERE action = 'report.ask'
                   ORDER BY id`) as { outcome: string; details: Any }[];

  beforeAll(async () => {
    app = await startSourcesApp({}, false, { askProvider: provider, askRate: rate });
    await makeDb(join(app.dataDir, "hr.duckdb"), [
      "CREATE TABLE people (id INTEGER PRIMARY KEY, email VARCHAR UNIQUE, team VARCHAR)",
      "INSERT INTO people VALUES (1, 'secret-a@x.io', 'Ops'), (2, 'secret-b@x.io', 'Dev')",
      "CREATE TABLE pay (person_id INTEGER REFERENCES people(id), salary INTEGER, days INTEGER)",
      "INSERT INTO pay VALUES (1, 111111, 5), (2, 222222, 7)",
    ]);
    await app.sources.run();
    const { sources } = await readJson(await req("/api/sources", { cookie: app.admin }));
    source = sources[0].id;
    const d = await readJson(
      await req("/api/models/draft", {
        json: { sources: [{ sourceId: source }] },
        cookie: app.admin,
      }),
    );
    const definition = reviewAll(d.definition) as ModelDefinition;
    definition.calculations = [
      {
        id: "mc:pay_per_day",
        label: "Pay per day",
        role: "measure",
        formula: `[${salary}] / [${days}]`,
      },
      {
        id: "mc:salary_k",
        label: "Salary in thousands",
        role: "measure",
        formula: `[${salary}] / 1000`,
      },
    ];
    const made = await readJson(
      await req("/api/models", {
        json: {
          name: "HR",
          description: "People and pay",
          sources: d.sources,
          definition,
          ...WRITE,
        },
        cookie: app.admin,
      }),
    );
    model = made.model.id;
    everyone = await everyoneId(app);
    await req(`/api/models/${model}/grants`, {
      method: "PUT",
      json: { groupIds: [everyone] },
      cookie: app.admin,
    });
    boss = await user("editor");
    staff = await user("editor");
    viewer = await user("viewer");
    const g = await readJson(await req("/api/groups", { json: { name: "HR" }, cookie: app.admin }));
    hr = g.group.id;
    await req(`/api/groups/${hr}/members`, { json: { userId: boss.id }, cookie: app.admin });
  }, 60_000);
  afterAll(() => app?.close());
  afterEach(async () => {
    provider.queue = [];
    provider.requests = [];
    const { protections } = await readJson(
      await req(`/api/sources/${source}/column-security`, { cookie: app.admin }),
    );
    for (const p of protections) await protect(p.table, p.column, null);
  });

  test("availability and who may ask; refusals before the provider record nothing", async () => {
    const before = (await audits()).length;
    expect(await readJson(await req("/api/ask", { cookie: viewer.cookie }))).toEqual({
      available: true,
    });
    expect((await ask(viewer, "salary by team")).status).toBe(403);
    expect((await ask(staff, "salary by team", "not-a-uuid")).status).toBe(404);
    const unknown = await ask(staff, "salary by team", crypto.randomUUID());
    expect(unknown.status).toBe(404);
    expect((await readJson(unknown)).error.message).toBe("Model not found");
    expect((await ask(staff, "   ")).status).toBe(400);
    expect((await ask(staff, "x".repeat(1001))).status).toBe(400);
    expect(provider.requests).toHaveLength(0);
    expect(await audits()).toHaveLength(before);
  });

  test("a valid plan becomes a one-block report with its interpretation", async () => {
    provider.queue.push(
      plan({
        filters: [{ field: team, op: "eq", values: ["Ops"] }],
        calculations: [
          { key: "k", label: "Thousands", role: "measure", formula: `[${salary}] / 1000` },
        ],
        measures: [salary, "calc:k"],
      }),
    );
    const r = await ask(boss, "  salary by team for Ops  ");
    expect(r.status).toBe(200);
    const b = await readJson(r);
    expect(b.attempts).toBe(1);
    expect(b.title).toBe("Salary by team");
    expect(b.definition.blocks).toHaveLength(1);
    expect(b.definition.blocks[0].type).toBe("chart");
    expect(b.definition.calculations[0].id).toMatch(/^rc:/);
    expect(b.interpretation.filters).toEqual(["Team is Ops"]);
    expect(b.interpretation.calculations[0]).toMatchObject({
      label: "Thousands",
      role: "measure",
      formula: "[Salary] / 1000",
    });
    // The provider saw the question, the date, the model and its fields; never data values.
    const sent = provider.text();
    expect(sent).toContain("salary by team for Ops");
    expect(sent).toContain("HR");
    expect(sent).toContain("People and pay");
    expect(sent).toContain(salary);
    expect(sent).toMatch(/Today is \d{4}-\d{2}-\d{2}/);
    expect(sent).not.toContain("secret-a@x.io");
    expect(sent).not.toContain("111111");
    // The answer can be created through the normal path.
    const folder = await sharedFolder(app, `Ask ${crypto.randomUUID().slice(0, 6)}`);
    const created = await req("/api/reports", {
      json: { name: b.title, modelId: model, folderId: folder, definition: b.definition, ...WRITE },
      cookie: boss.cookie,
    });
    expect(created.status).toBe(201);
    const [entry] = (await audits()).slice(-1);
    expect(entry).toMatchObject({
      outcome: "success",
      details: { outcome: "answered", attempts: 1 },
    });
    expect(JSON.stringify(entry?.details)).not.toContain("salary by team");
  });

  test("masked and hidden fields, and calculations over them, never reach the provider", async () => {
    await protect("pay", "salary", { [hr]: "full", [everyone]: "masked" });
    await protect("pay", "days", { [hr]: "full" });
    // A guess at a withheld field fails as unknown and is repaired; a calculation named like one
    // gets a distinct label.
    provider.queue.push(plan({ measures: [salary] }));
    provider.queue.push(
      plan({
        measures: ["calc:c"],
        calculations: [
          { key: "c", label: "Salary", role: "measure", formula: "[m:hr.main.pay.*.count] * 2" },
        ],
      }),
    );
    const r = await ask(staff, "average salary by team");
    expect(r.status).toBe(200);
    const b = await readJson(r);
    expect(b.attempts).toBe(2);
    expect(b.definition.calculations[0].label).toBe("Salary (2)");
    expect((await audits()).at(-1)).toMatchObject({
      outcome: "success",
      details: { outcome: "answered", attempts: 2 },
    });
    for (const text of [provider.text(0), provider.text(1)]) {
      expect(text).not.toContain("pay.days");
      expect(text).not.toContain("Pay per day");
      expect(text).not.toContain("mc:pay_per_day");
      // A calculation over the masked field alone is withheld too.
      expect(text).not.toContain("mc:salary_k");
      expect(text).not.toContain("Salary in thousands");
    }
    expect(provider.text(0)).not.toContain(salary);
    // The repair names only the id the plan used.
    const repair = provider.requests[1]?.messages.at(-1)?.content ?? "";
    expect(repair).toContain(salary);
    expect(repair).not.toContain("days");
  });

  test("three failing plans answer 422 ai_invalid with the last problems", async () => {
    for (let i = 0; i < 3; i++) provider.queue.push(plan({ measures: ["m:nope"] }));
    const r = await ask(staff, "something");
    expect(r.status).toBe(422);
    const b = await readJson(r);
    expect(b.error.code).toBe("ai_invalid");
    expect(b.error.details.problems.length).toBeGreaterThan(0);
    expect(provider.requests).toHaveLength(3);
    expect((await audits()).at(-1)).toMatchObject({
      outcome: "failure",
      details: { outcome: "invalid", attempts: 3 },
    });
  });

  test("pie with two categories and a chart without a measure are sent back, not trimmed", async () => {
    provider.queue.push(plan({ chart: "pie", rows: [team, email] }));
    provider.queue.push(plan({ measures: [] }));
    provider.queue.push(plan());
    const b = await readJson(await ask(boss, "salary by team"));
    expect(b.attempts).toBe(3);
    expect(provider.requests[1]?.messages.at(-1)?.content).toMatch(/category/i);
    expect(provider.requests[2]?.messages.at(-1)?.content).toMatch(/value/i);
  });

  test("a compile refusal is sent back as a fixed text that names no table", async () => {
    const compile = app.queries.compile.bind(app.queries);
    let refusals = 1;
    app.queries.compile = (...args) => {
      if (refusals-- > 0)
        throw new HttpError(403, "row_security", 'Rows of table "pay" are restricted');
      return compile(...args);
    };
    try {
      provider.queue.push(plan(), plan());
      const r = await ask(boss, "salary by team");
      expect(r.status).toBe(200);
      const repair = provider.requests[1]?.messages.at(-1)?.content ?? "";
      expect(repair).toContain("can't be queried together");
      expect(repair).not.toContain("pay");
      expect(repair).not.toContain("restricted");
    } finally {
      app.queries.compile = compile;
    }
  });

  test("unanswerable questions and provider failures", async () => {
    provider.queue.push(plan({ answerable: false, reason: "There's nothing about the weather" }));
    let r = await ask(staff, "will it rain?");
    expect(r.status).toBe(422);
    expect((await readJson(r)).error).toMatchObject({
      code: "ai_unanswerable",
      message: "There's nothing about the weather",
    });
    provider.queue.push(new ProviderError("timeout"));
    r = await ask(staff, "salary by team");
    expect(r.status).toBe(502);
    expect((await readJson(r)).error).toMatchObject({
      code: "ai_failed",
      message: "The AI provider did not answer in time",
    });
    const outcomes = (await audits()).slice(-2).map((a) => a.details.outcome);
    expect(outcomes).toEqual(["unanswerable", "failed"]);
  });

  test("a client that disconnects stops the question and it is recorded as cancelled", async () => {
    let started!: () => void;
    const waiting = new Promise<void>((r) => {
      started = r;
    });
    provider.queue.push(
      (signal) =>
        new Promise<AskPlan>((_, reject) => {
          started();
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    );
    const controller = new AbortController();
    const pending = req(`/api/models/${model}/ask`, {
      json: { question: "salary by team" },
      cookie: staff.cookie,
      signal: controller.signal,
    }).catch(() => null);
    await waiting;
    controller.abort();
    await pending;
    for (let i = 0; i < 50 && (await audits()).at(-1)?.details.outcome !== "cancelled"; i++)
      await Bun.sleep(20);
    expect((await audits()).at(-1)).toMatchObject({
      outcome: "failure",
      details: { outcome: "cancelled", attempts: 1 },
    });
    expect(provider.requests).toHaveLength(1);
  });

  test("a model that needs review answers 409 without calling the provider", async () => {
    await app.sql`UPDATE sources SET fingerprint = 'changed' WHERE id = ${source}`;
    const before = (await audits()).length;
    try {
      const r = await ask(staff, "salary by team");
      expect(r.status).toBe(409);
      expect((await readJson(r)).error.code).toBe("model_needs_review");
      expect(provider.requests).toHaveLength(0);
      expect(await audits()).toHaveLength(before);
    } finally {
      await app.sources.run();
      const [s] =
        await app.sql`SELECT fingerprint FROM model_version_sources WHERE source_id = ${source}`;
      await app.sql`UPDATE sources SET fingerprint = ${s.fingerprint} WHERE id = ${source}`;
    }
  });

  test("the 21st question in ten minutes answers 429 with Retry-After", async () => {
    const limited = await user("editor");
    for (let i = 0; i < 20; i++) rate.take(limited.id);
    const before = (await audits()).length;
    const r = await ask(limited, "salary by team");
    expect(r.status).toBe(429);
    expect(await audits()).toHaveLength(before);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(provider.requests).toHaveLength(0);
  });

  test("tokens need reports:write to ask and reports:read to check", async () => {
    const mint = async (scopes: string[]) =>
      (
        await readJson(
          await req("/api/tokens", {
            json: { name: `t ${scopes}`, scopes, expiresInDays: 1 },
            cookie: staff.cookie,
          }),
        )
      ).secret as string;
    const read = await mint(["reports:read"]);
    const auth = (t: string) => ({ authorization: `Bearer ${t}` });
    expect((await req("/api/ask", { headers: auth(read) })).status).toBe(200);
    const denied = await req(`/api/models/${model}/ask`, {
      json: { question: "x" },
      headers: auth(read),
    });
    expect(denied.status).toBe(403);
    expect((await readJson(denied)).error.message).toContain("reports:write");
  });
});

describe.skipIf(!hasDb)("ask your data, not configured", () => {
  let app: SourcesApp;
  let model: string;
  beforeAll(async () => {
    app = await startSourcesApp();
    await app.sources.run();
    const retail = await sourceByPath(app, "samples/retail.duckdb");
    const d = await readJson(
      await app.req("/api/models/draft", {
        json: { sources: [{ sourceId: retail.id }] },
        cookie: app.admin,
      }),
    );
    model = (
      await readJson(
        await app.req("/api/models", {
          json: {
            name: "Retail",
            sources: d.sources,
            definition: reviewAll(d.definition),
            ...WRITE,
          },
          cookie: app.admin,
        }),
      )
    ).model.id;
  }, 60_000);
  afterAll(() => app?.close());

  test("is unavailable; an unknown model is still 404", async () => {
    expect(await readJson(await app.req("/api/ask", { cookie: app.admin }))).toEqual({
      available: false,
    });
    const ask = (id: string) =>
      app.req(`/api/models/${id}/ask`, { json: { question: "x" }, cookie: app.admin });
    expect((await ask(crypto.randomUUID())).status).toBe(404);
    const r = await ask(model);
    expect(r.status).toBe(503);
    expect((await readJson(r)).error.code).toBe("ai_unavailable");
  });
});
