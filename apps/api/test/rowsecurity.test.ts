import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { ModelDefinition } from "@quackui/shared";
import { canViewRunData, rowAccess } from "../src/access/rows.ts";
import { loadConfig } from "../src/config.ts";
import { type QueryRunner, RunService } from "../src/runs/service.ts";
import {
  everyoneId,
  reviewAll,
  type SourcesApp,
  sharedFolder,
  sourceByPath,
  startSourcesApp,
} from "./fixtures.ts";
import { hasDb, readJson, settlePasswords } from "./harness.ts";

const D = (t: string, c: string) => `d:retail.main.${t}.${c}`;
const M = (t: string, c: string, a: string) => `m:retail.main.${t}.${c}.${a}`;
const country = D("dim_customer", "country");
const storeCountry = D("dim_store", "country");
const category = D("dim_product", "category");
const qty = M("sales", "quantity", "sum");
const UK = "United Kingdom";
const US = "United States";

const until = async <T>(fn: () => Promise<T | null | undefined | false>, ms = 20_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(100);
  }
};

describe.skipIf(!hasDb)("row-level security", () => {
  let app: SourcesApp;
  let model: string;
  let def: ModelDefinition;
  let version: number;
  let everyone: string;
  let folder: string;
  let report: string;
  let inventoryMeasure: string;
  type U = { id: string; cookie: string };
  let uk: U; // editor in UK Sales
  let uk2: U; // viewer in UK Sales
  let de: U; // viewer in US Sales
  let both: U; // viewer in UK Sales and Online-ish (store country DE)
  let none: U; // viewer with no rule
  let free: U; // viewer in an unrestricted group
  let ukGroup: string;
  let deGroup: string;
  let storeGroup: string;
  let freeGroup: string;

  const req = (path: string, init: RequestInit & { json?: unknown; cookie?: string } = {}) =>
    app.req(path, init);
  const body = async (p: Promise<Response>) => readJson(await p);
  const admin = () => app.admin;

  async function user(role: "admin" | "editor" | "viewer"): Promise<U> {
    const email = `${role}-${crypto.randomUUID().slice(0, 8)}@x.io`;
    const r = await req("/api/users", {
      json: {
        email,
        displayName: `${role} ${email.slice(-12, -5)}`,
        role,
        password: "password-123",
      },
      cookie: admin(),
    });
    const { user: u } = await readJson(r);
    await settlePasswords(app.sql);
    return { id: u.id, cookie: (await app.login(email, "password-123")).cookie ?? "" };
  }
  async function group(name: string, members: U[]): Promise<string> {
    const id = (await body(req("/api/groups", { json: { name }, cookie: admin() }))).group.id;
    for (const m of members)
      await req(`/api/groups/${id}/members`, { json: { userId: m.id }, cookie: admin() });
    return id;
  }
  const setRule = (groupId: string, rule: unknown, modelId = model) =>
    req(`/api/models/${modelId}/row-rules/${groupId}`, {
      method: "PUT",
      json: rule,
      cookie: admin(),
    });
  const security = (json: unknown, modelId = model) =>
    req(`/api/models/${modelId}/row-security`, { method: "PUT", json, cookie: admin() });
  const query = (cookie: string, spec: unknown, cache: "use" | "refresh" = "use") =>
    req(`/api/models/${model}/query`, { json: { spec, cache }, cookie });
  const rows = async (cookie: string, spec: unknown) => {
    const r = await query(cookie, spec);
    const b = await readJson(r);
    if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(b)}`);
    return b.rows as unknown[][];
  };
  const revision = async () =>
    (await body(req(`/api/models/${model}/row-security`, { cookie: admin() }))).policyRevision;

  async function createModel(name: string, edit?: (d: ModelDefinition) => ModelDefinition) {
    const s = await sourceByPath(app, "samples/retail.duckdb");
    const d = await body(
      req("/api/models/draft", { json: { sources: [{ sourceId: s.id }] }, cookie: admin() }),
    );
    let definition = reviewAll(d.definition) as ModelDefinition;
    if (edit) definition = edit(definition);
    const r = await req("/api/models", {
      json: { name, sources: d.sources, definition },
      cookie: admin(),
    });
    const b = await readJson(r);
    if (r.status !== 201) throw new Error(JSON.stringify(b));
    return b.model.id as string;
  }
  async function saveModel(
    modelId: string,
    edit: (d: ModelDefinition) => ModelDefinition,
    extra: object = {},
  ) {
    const cur = await body(req(`/api/models/${modelId}`, { cookie: admin() }));
    return req(`/api/models/${modelId}`, {
      method: "PUT",
      json: {
        name: cur.model.name,
        sources: cur.version.sources.map((s: { alias: string; sourceId: string }) => ({
          alias: s.alias,
          sourceId: s.sourceId,
        })),
        definition: edit(structuredClone(cur.version.definition)),
        expectedVersion: cur.model.currentVersion,
        ...extra,
      },
      cookie: admin(),
    });
  }

  beforeAll(async () => {
    app = await startSourcesApp({}, true, { jobs: true });
    await app.sources.run();
    everyone = await everyoneId(app);
    model = await createModel("Retail");
    await req(`/api/models/${model}/grants`, {
      method: "PUT",
      json: { groupIds: [everyone] },
      cookie: admin(),
    });
    const detail = await body(req(`/api/models/${model}`, { cookie: admin() }));
    def = detail.version.definition;
    version = detail.model.currentVersion;
    const inv = def.measures.find((m) => m.table.table === "inventory_snapshots");
    if (!inv) throw new Error("no inventory measure");
    inventoryMeasure = inv.id;
    uk = await user("editor");
    uk2 = await user("viewer");
    de = await user("viewer");
    both = await user("viewer");
    none = await user("viewer");
    free = await user("viewer");
    ukGroup = await group("UK Sales", [uk, uk2, both]);
    deGroup = await group("US Sales", [de]);
    storeGroup = await group("US Stores", [both]);
    freeGroup = await group("Head office", [free]);
    folder = await sharedFolder(app);
    const r = await req("/api/reports", {
      json: {
        name: "Sales",
        modelId: model,
        folderId: folder,
        definition: {
          filters: [],
          blocks: [{ id: "t", type: "table", columns: [country, qty] }],
        },
      },
      cookie: admin(),
    });
    report = (await readJson(r)).report.id;
  }, 60_000);
  afterAll(() => app?.close());

  describe("rules and settings", () => {
    test("only admins read or change rules and settings", async () => {
      for (const cookie of [uk.cookie, none.cookie]) {
        expect((await req(`/api/models/${model}/row-security`, { cookie })).status).toBe(403);
        expect(
          (
            await req(`/api/models/${model}/row-security`, {
              method: "PUT",
              json: { enabled: true },
              cookie,
            })
          ).status,
        ).toBe(403);
        expect(
          (
            await req(`/api/models/${model}/row-rules/${ukGroup}`, {
              method: "PUT",
              json: { unrestricted: true },
              cookie,
            })
          ).status,
        ).toBe(403);
        expect(
          (await req(`/api/models/${model}/row-security/preview?userId=${uk.id}`, { cookie }))
            .status,
        ).toBe(403);
      }
    });

    test("before any change everyone is unrestricted and the key is constant", async () => {
      const a = await rowAccess(app.sql, uk.id, model);
      const b = await rowAccess(app.sql, de.id, model);
      expect([a.restricted, a.scope, b.scope]).toEqual([false, "unrestricted", "unrestricted"]);
      expect(a.accessKey).toBe(b.accessKey);
      const r = await saveModel(model, (d) => ({
        ...d,
        dimensions: d.dimensions.map((x) => (x.id === category ? { ...x, label: "Category!" } : x)),
      }));
      expect(r.status).toBe(200);
      expect((await rowAccess(app.sql, uk.id, model)).accessKey).toBe(a.accessKey);
      const q = await readJson(await query(uk.cookie, { measures: [qty] }));
      expect(q.rowScope).toBeUndefined();
    });

    test("rules are validated and bound to the current version", async () => {
      const bad = [
        { conditions: [{ dimension: "d:nope", values: ["x"] }] },
        { conditions: [{ dimension: country, values: [1] }] },
        { conditions: [{ dimension: qty, values: ["x"] }] },
        { conditions: [] },
        { conditions: [{ dimension: country, values: [] }] },
      ];
      for (const b of bad) expect((await setRule(ukGroup, b)).status).toBe(400);
      const r0 = await revision();
      const ok = await body(
        setRule(ukGroup, { conditions: [{ dimension: country, values: [UK] }] }),
      );
      const rule = ok.rules.find((r: { groupId: string }) => r.groupId === ukGroup);
      expect(rule.conditions[0]).toMatchObject({
        dimension: country,
        column: "country",
        kind: "text",
        values: [UK],
      });
      expect(ok.policyRevision).toBe(r0 + 1);
      await setRule(deGroup, { conditions: [{ dimension: country, values: [US] }] });
      await setRule(storeGroup, { conditions: [{ dimension: storeCountry, values: [US] }] });
      await setRule(freeGroup, { unrestricted: true });
      expect(await revision()).toBe(r0 + 4);
    });

    test("enabling security bumps the revision and warns about unreachable facts", async () => {
      const r0 = await revision();
      const s = await body(security({ enabled: true }));
      expect([s.enabled, s.policyRevision]).toEqual([true, r0 + 1]);
      expect(
        s.warnings.some(
          (w: { groupId: string; factTable: string }) =>
            w.groupId === ukGroup && /inventory/i.test(w.factTable),
        ),
      ).toBe(true);
      // Same settings again change nothing.
      expect((await body(security({ enabled: true }))).policyRevision).toBe(r0 + 1);
      // Fact tables can't be open.
      const fact = def.tables.find((t) => t.role === "fact");
      const open = await security({
        enabled: true,
        openTables: [`retail.main.${fact?.ref.table}`],
      });
      expect([open.status, (await readJson(open)).error.code]).toEqual([400, "bad_open_table"]);
    });

    test("preview shows a user's effective filter", async () => {
      const p = await body(
        req(`/api/models/${model}/row-security/preview?userId=${uk.id}`, { cookie: admin() }),
      );
      expect(p.scope).toBe("limited");
      expect(p.filter.rules).toHaveLength(1);
      const n = await body(
        req(`/api/models/${model}/row-security/preview?userId=${none.id}`, { cookie: admin() }),
      );
      expect([n.scope, n.filter]).toEqual(["none", { kind: "none" }]);
      const f = await body(
        req(`/api/models/${model}/row-security/preview?userId=${free.id}`, { cookie: admin() }),
      );
      expect(f.scope).toBe("unrestricted");
    });
  });

  describe("enforcement", () => {
    test("an API token sees its owner's rows", async () => {
      const { secret } = await body(
        req("/api/tokens", { json: { name: "t", expiresInDays: 1 }, cookie: uk.cookie }),
      );
      const res = await fetch(`${app.base}/api/models/${model}/query`, {
        method: "POST",
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
        body: JSON.stringify({ spec: { dimensions: [country], measures: [qty] } }),
      });
      const got = (await readJson(res)).rows as unknown[][];
      expect(got.map((r) => r[0])).toEqual([UK]);
      expect(got).toEqual(await rows(uk.cookie, { dimensions: [country], measures: [qty] }));
    });

    test("a member's total equals the total of their rows", async () => {
      const [[ukTotal]] = (await rows(admin(), {
        measures: [qty],
        filters: [{ field: country, op: "eq", values: [UK] }],
      })) as [[number]];
      expect(await rows(uk.cookie, { measures: [qty] })).toEqual([[ukTotal]]);
      const all = await rows(admin(), { measures: [qty] });
      expect(await rows(free.cookie, { measures: [qty] })).toEqual(all);
    });

    test("the union of rules counts each row once", async () => {
      const [[expected]] = (await rows(admin(), {
        dimensions: [],
        measures: [qty],
        filters: [],
      })) as [[number]];
      const byPair = await rows(admin(), { dimensions: [country, storeCountry], measures: [qty] });
      const sum = byPair
        .filter((r) => r[0] === UK || r[1] === US)
        .reduce((n, r) => n + Number(r[2]), 0);
      expect(sum).toBeLessThan(Number(expected));
      expect(await rows(both.cookie, { measures: [qty] })).toEqual([[sum]]);
    });

    test("no applicable rule: zero rows, scope none; roles don't bypass", async () => {
      expect(await rows(none.cookie, { measures: [qty] })).toEqual([]);
      const r = await readJson(
        await query(none.cookie, { dimensions: [category], measures: [qty] }),
      );
      expect([r.rows, r.rowScope]).toEqual([[], "none"]);
      const ed = await user("editor");
      expect(await rows(ed.cookie, { measures: [qty] })).toEqual([]);
    });

    test("value lists and filters can't widen", async () => {
      expect(await rows(uk.cookie, { dimensions: [country] })).toEqual([[UK]]);
      expect(
        await rows(uk.cookie, {
          dimensions: [country],
          measures: [qty],
          filters: [{ field: country, op: "eq", values: [US] }],
        }),
      ).toEqual([]);
      const r = await readJson(await query(uk.cookie, { dimensions: [country], measures: [qty] }));
      expect(r.rowScope).toBe("limited");
    });

    test("unconnected facts are refused, alone and in a batch", async () => {
      const r = await query(uk.cookie, { measures: [qty, inventoryMeasure] });
      const b = await readJson(r);
      expect([r.status, b.error.code]).toEqual([403, "row_security_unreachable"]);
      expect(JSON.stringify(b)).not.toContain(UK);
      const batch = await body(
        req(`/api/models/${model}/query/batch`, {
          json: {
            expectedModelVersion: (await body(req(`/api/models/${model}`, { cookie: admin() })))
              .model.currentVersion,
            specs: [{ measures: [qty] }, { measures: [inventoryMeasure] }],
          },
          cookie: uk.cookie,
        }),
      );
      expect(batch.outcomes[0].result.rows).toHaveLength(1);
      expect(batch.outcomes[1].error.code).toBe("row_security_unreachable");
      // Unrestricted users still get it.
      expect((await query(free.cookie, { measures: [inventoryMeasure] })).status).toBe(200);
    });

    test("partitioned queries return only the caller's partitions and rows", async () => {
      const spec = { dimensions: [category], measures: [qty], partition: country, limit: 2 };
      const mine = await readJson(await query(uk.cookie, spec));
      expect(new Set(mine.rows.map((r: unknown[]) => r[0]))).toEqual(new Set([UK]));
      expect(mine.rows).toHaveLength(2);
      expect([mine.rowScope, mine.limitedPartitions]).toEqual(["limited", [UK]]);
      expect(await rows(uk.cookie, { measures: [qty], partition: country })).toEqual(
        await rows(admin(), {
          dimensions: [country],
          measures: [qty],
          filters: [{ field: country, op: "eq", values: [UK] }],
        }),
      );
      // Partitions on another dimension hold the caller's rows only.
      expect(await rows(uk.cookie, { measures: [qty], partition: category })).toEqual(
        await rows(admin(), {
          dimensions: [category],
          measures: [qty],
          filters: [{ field: country, op: "eq", values: [UK] }],
          sort: [{ field: category, dir: "asc" }],
        }),
      );
      const nothing = await readJson(await query(none.cookie, spec));
      expect([nothing.rows, nothing.limitedPartitions, nothing.rowScope]).toEqual([[], [], "none"]);
      const far = await query(uk.cookie, { measures: [inventoryMeasure], partition: category });
      expect([far.status, await readJson(far).then((b) => b.error.code)]).toEqual([
        403,
        "row_security_unreachable",
      ]);
    });

    test("an open table partitioned by a table that isn't open is filtered", async () => {
      const product = def.tables.find((t) => t.ref.table === "dim_product");
      const open = await security({
        enabled: true,
        openTables: [`retail.main.${product?.ref.table}`],
      });
      expect(open.status).toBe(200);
      try {
        // On its own it is open to anyone with a rule.
        expect(await rows(uk.cookie, { dimensions: [category] })).toEqual(
          await rows(admin(), { dimensions: [category] }),
        );
        const r = await query(uk.cookie, { dimensions: [category], partition: country });
        const b = await readJson(r);
        expect(r.status).toBe(200);
        expect(b.rows.length).toBeGreaterThan(0);
        expect(b.rows.every((x: unknown[]) => x[0] === UK)).toBe(true);
        expect(await rows(none.cookie, { dimensions: [category], partition: country })).toEqual([]);
      } finally {
        await security({ enabled: true, openTables: [] });
      }
    });

    test("SQL preview carries the caller's filter only", async () => {
      const p = await body(
        req(`/api/models/${model}/query/sql`, {
          json: { spec: { measures: [qty] } },
          cookie: uk.cookie,
        }),
      );
      expect(p.params).toContain(UK);
      expect(p.params).not.toContain(US);
      expect(p.rowScope).toBe("limited");
      const refused = await req(`/api/models/${model}/query/sql`, {
        json: { spec: { measures: [inventoryMeasure] } },
        cookie: uk.cookie,
      });
      expect(refused.status).toBe(403);
    });

    test("cache entries are per filter, and rule changes apply on the next request", async () => {
      const spec = { dimensions: [country], measures: [qty] };
      const a = await readJson(await query(uk.cookie, spec));
      const b = await readJson(await query(uk.cookie, spec));
      expect(b.cached).toBe(true);
      const c = await readJson(await query(de.cookie, spec));
      expect(c.rows.map((r: unknown[]) => r[0])).toEqual([US]);
      expect(a.rows.map((r: unknown[]) => r[0])).toEqual([UK]);
      // Same filter, different user: shared entry.
      expect((await readJson(await query(uk2.cookie, spec))).cached).toBe(true);
      await setRule(ukGroup, { conditions: [{ dimension: country, values: [US] }] });
      expect((await rows(uk.cookie, spec)).map((r) => r[0])).toEqual([US]);
      await setRule(ukGroup, { conditions: [{ dimension: country, values: [UK] }] });
      expect((await rows(uk.cookie, spec)).map((r) => r[0])).toEqual([UK]);
    });

    test("detail rows hold only the caller's rows, alone, in a batch and in preview", async () => {
      const detail = { dimensions: [country], measures: [qty], detail: { measure: qty } };
      const mine = await rows(uk.cookie, detail);
      expect(mine.length).toBeGreaterThan(1);
      expect(new Set(mine.map((r) => r[0]))).toEqual(new Set([UK]));
      const [[ukTotal]] = (await rows(uk.cookie, { measures: [qty] })) as [[number]];
      expect(mine.reduce((n, r) => n + Number(r[1]), 0)).toBe(Number(ukTotal));
      // Filters can't widen detail rows either.
      expect(
        await rows(uk.cookie, { ...detail, filters: [{ field: country, op: "eq", values: [US] }] }),
      ).toEqual([]);
      expect(await rows(none.cookie, detail)).toEqual([]);
      // Detail of a fact the rule can't reach is refused, naming no rule values.
      const refused = await query(uk.cookie, {
        measures: [inventoryMeasure],
        detail: { measure: inventoryMeasure },
      });
      const rb = await readJson(refused);
      expect([refused.status, rb.error.code]).toEqual([403, "row_security_unreachable"]);
      expect(JSON.stringify(rb)).not.toContain(UK);
      const batch = await body(
        req(`/api/models/${model}/query/batch`, {
          json: {
            expectedModelVersion: (await body(req(`/api/models/${model}`, { cookie: admin() })))
              .model.currentVersion,
            specs: [{ dimensions: [country], measures: [qty] }, detail],
          },
          cookie: uk.cookie,
        }),
      );
      expect(batch.outcomes[0].result.rows).toHaveLength(1);
      expect(batch.outcomes[1].result.rows.length).toBe(mine.length);
      const preview = await body(
        req(`/api/models/${model}/query/sql`, { json: { spec: detail }, cookie: uk.cookie }),
      );
      expect(preview.params).toContain(UK);
      expect(preview.sql).not.toContain("GROUP BY");
    });

    test("detail and aggregate queries don't share cache entries", async () => {
      const agg = { dimensions: [country], measures: [qty] };
      await query(uk.cookie, agg);
      expect((await readJson(await query(uk.cookie, agg))).cached).toBe(true);
      const d = await readJson(
        await query(uk.cookie, { ...agg, limit: 7, detail: { measure: qty } }),
      );
      expect([d.cached, d.rows.length, d.truncated]).toEqual([false, 7, true]);
      const a = await readJson(await query(uk.cookie, { ...agg, limit: 7 }));
      expect(a.rows).toHaveLength(1);
    });

    test("model detail carries the caller's scope", async () => {
      expect((await body(req(`/api/models/${model}`, { cookie: uk.cookie }))).rowScope).toBe(
        "limited",
      );
      expect((await body(req(`/api/models/${model}`, { cookie: none.cookie }))).rowScope).toBe(
        "none",
      );
      expect((await body(req(`/api/models/${model}`, { cookie: admin() }))).rowScope).toBe(
        "unrestricted",
      );
    });
  });

  describe("rule validity", () => {
    test("removing a rule dimension is refused, naming the groups", async () => {
      const r = await saveModel(model, (d) => ({
        ...d,
        dimensions: d.dimensions.filter((x) => x.id !== country),
      }));
      const b = await readJson(r);
      expect([r.status, b.error.code]).toEqual([409, "row_rule_conflict"]);
      expect(b.error.message).toContain("UK Sales");
      expect(b.error.details.removed[0].groups).toEqual(["UK Sales", "US Sales"]);
    });

    test("a changed binding needs confirmation, which rebinds the rules", async () => {
      const edit = (d: ModelDefinition) => ({
        ...d,
        dimensions: d.dimensions.map((x) => (x.id === country ? { ...x, column: "region" } : x)),
      });
      const r = await saveModel(model, edit);
      expect([r.status, (await readJson(r)).error.code]).toEqual([409, "row_rule_conflict"]);
      const r0 = await revision();
      const ok = await saveModel(model, edit, { confirmRowRules: [country] });
      expect(ok.status).toBe(200);
      expect(await revision()).toBeGreaterThan(r0);
      // Each moved rule is a change of access, with the columns it left and went to.
      const moved = await app.sql`
        SELECT details->>'group' AS name, details->'rebound'->0->>'from' AS was,
          details->'rebound'->0->>'to' AS now
        FROM audit_log WHERE action = 'model.row_rule_save' AND target_id = ${model}
          AND details->>'modelSaved' = 'true'`;
      expect(moved.map((m: { name: string }) => m.name).sort()).toEqual(["UK Sales", "US Sales"]);
      expect(moved[0].was).toEndWith(".country (text)");
      expect(moved[0].now).toEndWith(".region (text)");
      const s = await body(req(`/api/models/${model}/row-security`, { cookie: admin() }));
      expect(
        s.rules.find((x: { groupId: string }) => x.groupId === ukGroup).conditions[0].column,
      ).toBe("region");
      // Back to the country column.
      const back = await saveModel(
        model,
        (d) => ({
          ...d,
          dimensions: d.dimensions.map((x) => (x.id === country ? { ...x, column: "country" } : x)),
        }),
        { confirmRowRules: [country] },
      );
      expect(back.status).toBe(200);
    });

    test("a rule that no longer applies refuses limited users at query time", async () => {
      const [r] = await app.sql`SELECT conditions FROM model_row_rules
        WHERE model_id = ${model} AND group_id = ${ukGroup}`;
      const conds = typeof r.conditions === "string" ? JSON.parse(r.conditions) : r.conditions;
      await app.sql`UPDATE model_row_rules SET conditions = ${JSON.stringify([
        { ...conds[0], column: "city" },
      ])}::jsonb WHERE model_id = ${model} AND group_id = ${ukGroup}`;
      const q = await query(uk.cookie, { measures: [qty] }, "refresh");
      expect([q.status, (await readJson(q)).error.code]).toEqual([403, "row_security_invalid"]);
      expect((await query(free.cookie, { measures: [qty] })).status).toBe(200);
      await setRule(ukGroup, { conditions: [{ dimension: country, values: [UK] }] });
    });

    test("deleting a group with rules bumps the revision and gives no rows", async () => {
      const temp = await user("viewer");
      const g = await group("Temp", [temp]);
      await setRule(g, { unrestricted: true });
      const list = await body(req("/api/groups", { cookie: admin() }));
      expect(list.groups.find((x: { id: string }) => x.id === g).rowRuleCount).toBe(1);
      expect((await rows(temp.cookie, { measures: [qty] })).length).toBe(1);
      const r0 = await revision();
      expect((await req(`/api/groups/${g}`, { method: "DELETE", cookie: admin() })).status).toBe(
        204,
      );
      expect(await revision()).toBe(r0 + 1);
      expect(await rows(temp.cookie, { measures: [qty] })).toEqual([]);
    });
  });

  describe("source statistics", () => {
    test("non-admins get no statistics of secured tables, admins get all", async () => {
      const s = await sourceByPath(app, "samples/retail.duckdb");
      const v = await body(req(`/api/sources/${s.id}`, { cookie: none.cookie }));
      const sales = v.catalog.tables.find((t: { name: string }) => t.name === "sales");
      expect(sales.rowCount).toBeUndefined();
      expect(sales.columns.length).toBeGreaterThan(0);
      expect(Object.keys(v.stats.columns).some((k) => k.endsWith(".sales"))).toBe(false);
      expect(v.withheldStats).toContain("main.sales");
      const a = await body(req(`/api/sources/${s.id}`, { cookie: admin() }));
      expect(
        a.catalog.tables.find((t: { name: string }) => t.name === "sales").rowCount,
      ).toBeGreaterThan(0);
      expect(a.withheldStats).toBeUndefined();
    });
  });

  describe("overlapping models", () => {
    let twin: string;
    test("granting an unsecured twin needs an acknowledgement", async () => {
      twin = await createModel("Retail twin", (d) => ({
        ...d,
        tables: d.tables.map((t) => (t.ref.table === "returns" ? { ...t, role: "ignored" } : t)),
        measures: d.measures.filter((m) => m.table.table !== "returns"),
        joins: d.joins.filter(
          (j) => j.from.table.table !== "returns" && j.to.table.table !== "returns",
        ),
        dimensions: d.dimensions.filter((x) => x.table.table !== "returns"),
      }));
      const r = await req(`/api/models/${twin}/grants`, {
        method: "PUT",
        json: { groupIds: [ukGroup] },
        cookie: admin(),
      });
      const b = await readJson(r);
      expect([r.status, b.error.code]).toEqual([409, "row_security_overlap"]);
      const overlaps = b.error.details.overlaps as {
        securedModelId: string;
        otherModelId: string;
        table: string;
      }[];
      expect(overlaps.every((o) => o.securedModelId === model && o.otherModelId === twin)).toBe(
        true,
      );
      expect(overlaps.map((o) => o.table)).toContain("sales");
      expect(overlaps.map((o) => o.table)).not.toContain("returns");
      const ok = await req(`/api/models/${twin}/grants`, {
        method: "PUT",
        json: { groupIds: [ukGroup], acknowledgeOverlap: overlaps },
        cookie: admin(),
      });
      expect(ok.status).toBe(200);
      for (const id of [model, twin]) {
        const s = await body(req(`/api/models/${id}/row-security`, { cookie: admin() }));
        expect(s.overlaps.pending).toEqual([]);
        expect(s.overlaps.acknowledged.length).toBe(overlaps.length);
        expect(s.overlaps.acknowledged[0].acknowledgedAt).toBeTruthy();
      }
    });

    test("a version adding another shared table needs a new acknowledgement", async () => {
      const edit = (d: ModelDefinition) => {
        const full = def;
        return {
          ...full,
          dimensions: full.dimensions,
          measures: full.measures,
          joins: full.joins,
          tables: full.tables,
          hierarchies: d.hierarchies,
        };
      };
      const r = await saveModel(twin, edit);
      const b = await readJson(r);
      expect([r.status, b.error.code]).toEqual([409, "row_security_overlap"]);
      const pending = b.error.details.overlaps;
      expect(pending.map((o: { table: string }) => o.table)).toEqual(["returns"]);
      expect((await saveModel(twin, edit, { acknowledgeOverlap: pending })).status).toBe(200);
    });

    test("enabling security on a model with an open twin is refused until acknowledged", async () => {
      const other = await createModel("Retail third");
      await req(`/api/models/${other}/grants`, {
        method: "PUT",
        json: { groupIds: [everyone] },
        cookie: admin(),
      });
      // `other` overlaps both secured Retail (needs ack on grant) — acknowledge that first.
      const g = await readJson(
        await req(`/api/models/${other}/grants`, {
          method: "PUT",
          json: { groupIds: [everyone] },
          cookie: admin(),
        }),
      );
      expect(g.error.code).toBe("row_security_overlap");
      await req(`/api/models/${other}/grants`, {
        method: "PUT",
        json: { groupIds: [everyone], acknowledgeOverlap: g.error.details.overlaps },
        cookie: admin(),
      });
      const r = await security({ enabled: true }, twin);
      const b = await readJson(r);
      expect([r.status, b.error.code]).toEqual([409, "row_security_overlap"]);
      expect(
        b.error.details.overlaps.every((o: { otherModelId: string }) => o.otherModelId === other),
      ).toBe(true);
      expect(
        (await body(req(`/api/models/${twin}/row-security`, { cookie: admin() }))).enabled,
      ).toBe(false);
      const ok = await security(
        { enabled: true, acknowledgeOverlap: b.error.details.overlaps },
        twin,
      );
      expect(ok.status).toBe(200);
      await security({ enabled: false }, twin);
    });

    test("a concurrent enable and grant can't both skip the check", async () => {
      const a = await createModel("Race A");
      const b = await createModel("Race B");
      const [enable, grant] = await Promise.all([
        security({ enabled: true }, a),
        req(`/api/models/${b}/grants`, {
          method: "PUT",
          json: { groupIds: [deGroup] },
          cookie: admin(),
        }),
      ]);
      // B also overlaps the secured Retail, so the grant is refused either way; then A's enable
      // and B's grant must not both have succeeded unacknowledged.
      expect(grant.status).toBe(409);
      expect(enable.status === 200 || enable.status === 409).toBe(true);
      const acked = await app.sql`SELECT 1 FROM model_overlap_acks
        WHERE secured_model_id = ${a} AND other_model_id = ${b}`;
      const granted = await app.sql`SELECT 1 FROM model_grants WHERE model_id = ${b}`;
      expect(!(enable.status === 200 && granted.length > 0 && acked.length === 0)).toBe(true);
    });
  });

  describe("runs", () => {
    const start = async (cookie: string) => {
      const r = await req(`/api/reports/${report}/runs`, { json: { answers: {} }, cookie });
      expect(r.status).toBe(202);
      return (await readJson(r)).run.id as string;
    };
    const runOf = async (id: string, cookie: string) =>
      (await body(req(`/api/runs/${id}`, { cookie }))).run;
    const finished = (id: string) =>
      until(async () => {
        const r = await runOf(id, admin());
        return r.status !== "queued" && r.status !== "running" ? r : null;
      });
    const results = async (id: string, cookie: string) =>
      body(req(`/api/runs/${id}/results`, { cookie }));

    test("a manual run uses the starter's rows and records their key", async () => {
      const id = await start(uk.cookie);
      const run = await finished(id);
      expect(run.status).toBe("succeeded");
      const res = await results(id, uk.cookie);
      expect(res.results[0].result.rows.map((r: unknown[]) => r[0])).toEqual([UK]);
      const [row] = await app.sql`SELECT access_key FROM report_runs WHERE id = ${id}`;
      expect(row.access_key).toBe((await rowAccess(app.sql, uk.id, model)).accessKey);
      // Same scope: another member of the same single group reads it.
      expect((await results(id, uk2.cookie)).results).toHaveLength(1);
      expect((await runOf(id, uk2.cookie)).queries.length).toBeGreaterThan(0);
      // Admins read everything.
      expect((await results(id, admin())).results).toHaveLength(1);
    });

    test("another scope sees only basic facts, in every response", async () => {
      const id = await start(uk.cookie);
      await finished(id);
      const d = await runOf(id, de.cookie);
      expect(d.dataWithheld).toBe(true);
      expect([d.queries, d.logs, d.error, d.resolvedPeriods]).toEqual([[], [], null, null]);
      expect(d.status).toBe("succeeded");
      expect(JSON.stringify(d)).not.toContain(UK);
      const res = await results(id, de.cookie);
      expect(res).toEqual({ results: [], dataWithheld: true });
      const list = await body(req(`/api/runs?reportId=${report}`, { cookie: de.cookie }));
      const item = list.runs.find((r: { id: string }) => r.id === id);
      expect([item.dataWithheld, item.error]).toEqual([true, null]);
      // `both` has a superset of the UK rows, still a different key.
      expect((await runOf(id, both.cookie)).dataWithheld).toBe(true);
    });

    test("a rule change later withholds earlier runs", async () => {
      const id = await start(uk2.cookie);
      await finished(id);
      expect((await runOf(id, uk2.cookie)).dataWithheld).toBeUndefined();
      await setRule(ukGroup, { conditions: [{ dimension: country, values: [UK, US] }] });
      expect((await runOf(id, uk2.cookie)).dataWithheld).toBe(true);
      await setRule(ukGroup, { conditions: [{ dimension: country, values: [UK] }] });
      // The revision moved on: the old key never comes back.
      expect((await runOf(id, uk2.cookie)).dataWithheld).toBe(true);
    });

    test("cancelling another scope's run returns no data", async () => {
      const [row] = await app.sql`
        INSERT INTO report_runs (report_id, report_name, trigger, requested_by, run_as, status,
          definition, report_revision, model_id, access_key, started_at)
        VALUES (${report}, 'Sales', 'manual', ${de.id}, ${de.id}, 'running', '{"filters":[],"blocks":[]}',
          1, ${model}, 'other-key', now()) RETURNING id`;
      await app.sql`INSERT INTO run_logs (run_id, level, message) VALUES (${row.id}, 'info', 'secret log')`;
      const r = await req(`/api/runs/${row.id}/cancel`, { method: "POST", cookie: uk.cookie });
      const b = await readJson(r);
      expect(r.status).toBe(200);
      expect(b.run.cancelRequested).toBe(true);
      expect(b.run.dataWithheld).toBe(true);
      expect(JSON.stringify(b)).not.toContain("secret log");
    });

    test("runs recorded before this change: readable only while never secured", async () => {
      const insertOld = async (withQuery: boolean) => {
        const [row] = await app.sql`
          INSERT INTO report_runs (report_id, report_name, trigger, requested_by, run_as, status,
            definition, report_revision, model_id, model_version)
          VALUES (${report}, 'Sales', 'manual', ${uk.id}, ${uk.id}, 'succeeded',
            '{"filters":[],"blocks":[]}', 1, ${model}, ${version}) RETURNING id`;
        if (withQuery)
          await app.sql`INSERT INTO run_queries (run_id, seq, block_id, part, status, sql)
            VALUES (${row.id}, 1, 't', 'main', 'ok', 'SELECT 1')`;
        return row.id as string;
      };
      const executed = await insertOld(true);
      const empty = await insertOld(false);
      const ukActor = { id: uk.id, role: "editor" as const };
      const run = (id: string) => ({ id, report_id: report, model_id: model, access_key: null });
      expect(await canViewRunData(app.sql, ukActor, run(executed))).toBe(false);
      expect(await canViewRunData(app.sql, ukActor, run(empty))).toBe(true);
      // An unknown model or user denies.
      expect(
        await canViewRunData(app.sql, ukActor, { ...run(executed), model_id: crypto.randomUUID() }),
      ).toBe(false);
      expect(
        await canViewRunData(app.sql, { id: crypto.randomUUID(), role: "viewer" }, run(empty)),
      ).toBe(false);
    });

    test("a scheduled run uses the owner's rows", async () => {
      const id = await app.runs.start(
        report,
        {},
        {
          kind: "schedule",
          scheduleId: null as unknown as string,
          scheduleName: "Daily",
          scheduledFor: null,
          jobId: crypto.randomUUID(),
          ownerId: uk.id,
          timeZone: "UTC",
        },
      );
      const run = await finished(id);
      // The owner must be able to edit schedules: a UK editor can.
      expect(run.status).toBe("succeeded");
      const res = await results(id, admin());
      expect(res.results[0].result.rows.map((r: unknown[]) => r[0])).toEqual([UK]);
    });
  });

  describe("run ownership and timing", () => {
    test("saving a schedule makes the saver its owner, and later runs use their rows", async () => {
      const created = await body(
        req(`/api/reports/${report}/schedules`, {
          json: { name: "Nightly", cron: "0 3 * * *", timezone: "UTC", answers: {} },
          cookie: uk.cookie,
        }),
      );
      const sid = created.schedule.id;
      const [before] = await app.sql`SELECT owner_id FROM report_schedules WHERE id = ${sid}`;
      expect(before.owner_id).toBe(uk.id);
      const saved = await req(`/api/schedules/${sid}`, {
        method: "PUT",
        json: { name: "Nightly", cron: "0 3 * * *", timezone: "UTC", answers: {}, enabled: false },
        cookie: admin(),
      });
      expect(saved.status).toBe(200);
      const [after] = await app.sql`SELECT owner_id FROM report_schedules WHERE id = ${sid}`;
      const id = await app.runs.start(
        report,
        {},
        {
          kind: "schedule",
          scheduleId: sid,
          scheduleName: "Nightly",
          scheduledFor: null,
          jobId: crypto.randomUUID(),
          ownerId: after.owner_id,
          timeZone: "UTC",
        },
      );
      await until(async () => {
        const [r] = await app.sql`SELECT status FROM report_runs WHERE id = ${id}`;
        return r.status !== "queued" && r.status !== "running";
      });
      const res = await body(req(`/api/runs/${id}/results`, { cookie: admin() }));
      const countries = res.results[0].result.rows.map((r: unknown[]) => r[0]);
      expect(countries).toContain(UK);
      expect(countries).toContain(US);
    });

    test("the filter is evaluated when execution starts and kept for the whole run", async () => {
      // Change the rule right after the run loaded its filter: its queries keep the old one.
      const runner: QueryRunner = {
        loadPinned: async (as, m) => {
          const loaded = await app.queries.loadPinned(as, m);
          await setRule(ukGroup, { conditions: [{ dimension: country, values: [US] }] });
          return loaded;
        },
        prepare: (loaded, spec, asOf) => app.queries.prepare(loaded, spec, asOf),
      };
      const service = new RunService(app.sql, loadConfig({}).runs, runner);
      const [r] = await app.sql`
        INSERT INTO report_runs (report_id, report_name, trigger, status, definition, report_revision,
          model_id, answers, run_as, requested_by)
        SELECT id, name, 'manual', 'queued', definition, revision, model_id, '{}'::jsonb, ${uk.id}, ${uk.id}
        FROM reports WHERE id = ${report} RETURNING id`;
      const before = (await rowAccess(app.sql, uk.id, model)).accessKey;
      await service.execute(r.id);
      const qs = await app.sql`SELECT params, result FROM run_queries WHERE run_id = ${r.id}`;
      const result = typeof qs[0].result === "string" ? JSON.parse(qs[0].result) : qs[0].result;
      expect(result.rows.map((x: unknown[]) => x[0])).toEqual([UK]);
      const [row] = await app.sql`SELECT access_key FROM report_runs WHERE id = ${r.id}`;
      expect(row.access_key).toBe(before);
      await setRule(ukGroup, { conditions: [{ dimension: country, values: [UK] }] });
    });
  });

  describe("access key", () => {
    test("changes with rules, open tables, joins, bindings and rule dimensions", async () => {
      const key = async () => (await rowAccess(app.sql, uk.id, model)).accessKey;
      const k0 = await key();
      expect(await key()).toBe(k0);
      await setRule(ukGroup, { conditions: [{ dimension: country, values: [UK, US] }] });
      const k1 = await key();
      expect(k1).not.toBe(k0);
      const dimTable = def.tables.find(
        (t) => t.role === "dimension" && t.ref.table === "dim_promotion",
      );
      await security({ enabled: true, openTables: [`retail.main.${dimTable?.ref.table}`] });
      const k2 = await key();
      expect(k2).not.toBe(k1);
      // A join change alone (revision unchanged) changes the identity part of the key.
      const r = await saveModel(model, (d) => ({
        ...d,
        joins: d.joins.filter((j) => j.to.table.table !== "dim_promotion"),
      }));
      expect(r.status).toBe(200);
      const k3 = await key();
      expect(k3).not.toBe(k2);
      // Rule dimension binding: a confirmed rebind changes it too.
      const rb = await saveModel(
        model,
        (d) => ({
          ...d,
          dimensions: d.dimensions.map((x) => (x.id === country ? { ...x, column: "region" } : x)),
        }),
        { confirmRowRules: [country] },
      );
      expect(rb.status).toBe(200);
      expect(await key()).not.toBe(k3);
    });

    test("an enabled model with no rules is restricted; turning it off changes keys", async () => {
      const lone = await createModel("Lonely");
      const refused = await readJson(await security({ enabled: true }, lone));
      expect(refused.error.code).toBe("row_security_overlap");
      await security({ enabled: true, acknowledgeOverlap: refused.error.details.overlaps }, lone);
      const a = await rowAccess(app.sql, none.id, lone);
      expect([a.restricted, a.scope]).toEqual([true, "none"]);
      await security({ enabled: false }, lone);
      const b = await rowAccess(app.sql, none.id, lone);
      expect([b.restricted, b.scope]).toEqual([false, "unrestricted"]);
      expect(b.accessKey).not.toBe(a.accessKey);
    });
  });

  describe("settings stay consistent", () => {
    /** Sends `call`, and again with the overlaps it was refused for. */
    async function acked(call: (ack?: unknown) => Promise<Response>) {
      const r = await call();
      if (r.status !== 409) return r;
      const b = await readJson(r);
      expect(b.error.code).toBe("row_security_overlap");
      return call(b.error.details.overlaps);
    }

    test("saving only open tables keeps the switch as it is", async () => {
      const m = await createModel("Switch kept");
      expect(
        (await acked((ack) => security({ enabled: true, acknowledgeOverlap: ack }, m))).status,
      ).toBe(200);
      const store = def.tables.find((t) => t.ref.table === "dim_store");
      if (!store) throw new Error("no dim_store");
      const key = `${store.ref.alias}.${store.ref.schema}.${store.ref.table}`;
      const r = await body(security({ openTables: [key] }, m));
      expect([r.enabled, r.openTables]).toEqual([true, [key]]);
    });

    test("turning security off is refused while it opens an unacknowledged path", async () => {
      const m = await createModel("Twin off");
      expect(
        (await acked((ack) => security({ enabled: true, acknowledgeOverlap: ack }, m))).status,
      ).toBe(200);
      const grant = await acked((ack) =>
        req(`/api/models/${m}/grants`, {
          method: "PUT",
          json: { groupIds: [everyone], ...(ack ? { acknowledgeOverlap: ack } : {}) },
          cookie: admin(),
        }),
      );
      expect(grant.status).toBe(200);
      const off = await security({ enabled: false }, m);
      const b = await readJson(off);
      expect([off.status, b.error.code]).toEqual([409, "row_security_overlap"]);
      expect(
        b.error.details.overlaps.some(
          (o: { securedModelId: string; otherModelId: string }) =>
            o.securedModelId === model && o.otherModelId === m,
        ),
      ).toBe(true);
      expect((await body(req(`/api/models/${m}/row-security`, { cookie: admin() }))).enabled).toBe(
        true,
      );
      const ok = await security(
        { enabled: false, acknowledgeOverlap: b.error.details.overlaps },
        m,
      );
      expect(ok.status).toBe(200);
      await req(`/api/models/${m}/grants`, {
        method: "PUT",
        json: { groupIds: [] },
        cookie: admin(),
      });
    });

    test("a model save drops open tables the new version no longer has", async () => {
      const m = await createModel("Pruned");
      await security({ openTables: [] }, m);
      await app.sql`UPDATE model_row_security SET open_tables = ${JSON.stringify(["retail.main.gone"])}::jsonb
        WHERE model_id = ${m}`;
      // The switch still works with the stale key in place.
      expect(
        (await acked((ack) => security({ enabled: true, acknowledgeOverlap: ack }, m))).status,
      ).toBe(200);
      await app.sql`UPDATE model_row_security SET open_tables = ${JSON.stringify(["retail.main.gone"])}::jsonb
        WHERE model_id = ${m}`;
      const r = await acked((ack) =>
        saveModel(m, (d) => d, ack ? { acknowledgeOverlap: ack } : {}),
      );
      expect(r.status).toBe(200);
      expect(
        (await body(req(`/api/models/${m}/row-security`, { cookie: admin() }))).openTables,
      ).toEqual([]);
      const [pruned] = await app.sql`
        SELECT details->'changes'->'openTables'->'from'->>0 AS was FROM audit_log
        WHERE action = 'model.row_security' AND target_id = ${m}
          AND details->>'modelSaved' = 'true'`;
      expect(pruned?.was).toBe("retail.main.gone");
    });

    test("a run answers 404 once the user loses use of its model", async () => {
      const m = await createModel("Run gated");
      const grant = (groupIds: string[]) =>
        acked((ack) =>
          req(`/api/models/${m}/grants`, {
            method: "PUT",
            json: { groupIds, ...(ack ? { acknowledgeOverlap: ack } : {}) },
            cookie: admin(),
          }),
        );
      expect((await grant([everyone])).status).toBe(200);
      const rep = await body(
        req("/api/reports", {
          json: {
            name: "Gated",
            modelId: m,
            folderId: folder,
            definition: {
              filters: [],
              blocks: [{ id: "t", type: "table", columns: [country, qty] }],
            },
          },
          cookie: admin(),
        }),
      );
      const started = await body(
        req(`/api/reports/${rep.report.id}/runs`, { json: { answers: {} }, cookie: admin() }),
      );
      const runId = started.run.id as string;
      expect((await req(`/api/runs/${runId}`, { cookie: uk.cookie })).status).toBe(200);
      expect((await grant([])).status).toBe(200);
      expect((await req(`/api/runs/${runId}`, { cookie: uk.cookie })).status).toBe(404);
      expect((await req(`/api/runs/${runId}/results`, { cookie: uk.cookie })).status).toBe(404);
      await until(async () => {
        const [x] = await app.sql`SELECT status FROM report_runs WHERE id = ${runId}`;
        return x.status !== "queued" && x.status !== "running";
      });
    });

    test("a confirmed rebind to another kind needs values of that kind", async () => {
      const m = await createModel("Rekind");
      const g = await group("Rekind group", []);
      expect(
        (await setRule(g, { conditions: [{ dimension: country, values: [UK] }] }, m)).status,
      ).toBe(200);
      const r = await saveModel(
        m,
        (d) => ({
          ...d,
          dimensions: d.dimensions.map((x) =>
            x.id === country ? { ...x, column: "customer_id", kind: "number" as const } : x,
          ),
        }),
        { confirmRowRules: [country] },
      );
      const b = await readJson(r);
      expect([r.status, b.error.code]).toEqual([409, "row_rule_conflict"]);
      expect(b.error.message).toContain("isn't a number value");
      const rule = (await body(req(`/api/models/${m}/row-security`, { cookie: admin() }))).rules[0];
      expect(rule.conditions[0]).toMatchObject({ column: "country", kind: "text" });
    });
  });

  /**
   * Sentinel: rows of the United States must never reach a UK-only member or a user with no rule,
   * through any route that returns data. Browser data commands (runs.inspect, runs.results,
   * runs.list, sources.inspect, models.inspect, report rendering) call these same routes.
   */
  describe("sentinel rows", () => {
    test("no data-returning route shows rows outside the caller's rule", async () => {
      // Earlier tests rebind the country dimension; put it back on its column.
      const cur = await body(req(`/api/models/${model}`, { cookie: admin() }));
      if (
        cur.version.definition.dimensions.find((x: { id: string }) => x.id === country).column !==
        "country"
      ) {
        const fix = await saveModel(
          model,
          (d) => ({
            ...d,
            dimensions: d.dimensions.map((x) =>
              x.id === country ? { ...x, column: "country" } : x,
            ),
          }),
          { confirmRowRules: [country] },
        );
        expect(fix.status).toBe(200);
      }
      await security({ enabled: true, openTables: [] });
      await setRule(ukGroup, { conditions: [{ dimension: country, values: [UK] }] });
      const s = await sourceByPath(app, "samples/retail.duckdb");
      const current = (await body(req(`/api/models/${model}`, { cookie: admin() }))).model
        .currentVersion;
      const specs = [
        { dimensions: [country], measures: [qty] },
        { dimensions: [country] },
        { dimensions: [country, category], measures: [qty] },
        {
          dimensions: [country],
          measures: [qty],
          filters: [{ field: country, op: "eq", values: [US] }],
        },
        // Sectioned blocks.
        { measures: [qty], partition: country },
        { dimensions: [category], measures: [qty], partition: country, limit: 2 },
        { dimensions: [country, category], measures: [qty], partition: country, limit: 1 },
      ];
      // An admin's run and cached queries hold US rows.
      for (const spec of specs) expect(JSON.stringify(await rows(admin(), spec))).toContain(US);
      const r = await req(`/api/reports/${report}/runs`, {
        json: { answers: {} },
        cookie: admin(),
      });
      const runId = (await readJson(r)).run.id as string;
      await until(async () => {
        const [x] = await app.sql`SELECT status FROM report_runs WHERE id = ${runId}`;
        return x.status !== "queued" && x.status !== "running";
      });
      expect(
        JSON.stringify(await body(req(`/api/runs/${runId}/results`, { cookie: admin() }))),
      ).toContain(US);

      for (const who of [uk, none]) {
        const seen: string[] = [];
        const grab = async (path: string, init: RequestInit & { json?: unknown } = {}) => {
          const res = await req(path, { ...init, cookie: who.cookie });
          // SQL text and params echo the caller's own filter and rule; data is everything else.
          const text = JSON.stringify(await res.json(), (k, v) =>
            k === "sql" || k === "params" ? undefined : v,
          );
          seen.push(`${path} ${text}`);
        };
        for (const spec of specs) {
          await grab(`/api/models/${model}/query`, { json: { spec, cache: "use" } });
          await grab(`/api/models/${model}/query`, { json: { spec, cache: "refresh" } });
          await grab(`/api/models/${model}/query/sql`, { json: { spec } });
        }
        await grab(`/api/models/${model}/query/batch`, {
          json: { expectedModelVersion: current, specs },
        });
        await grab(`/api/models/${model}`);
        await grab(`/api/runs/${runId}`);
        await grab(`/api/runs/${runId}/results`);
        await grab(`/api/runs?reportId=${report}`);
        await grab(`/api/runs`);
        await grab(`/api/sources/${s.id}`);
        await grab(`/api/sources`);
        // A run of their own holds only their rows.
        const own = await req(`/api/reports/${report}/runs`, {
          json: { answers: {} },
          cookie: who.cookie,
        });
        const ownId = (await readJson(own)).run.id as string;
        await until(async () => {
          const [x] = await app.sql`SELECT status FROM report_runs WHERE id = ${ownId}`;
          return x.status !== "queued" && x.status !== "running";
        });
        await grab(`/api/runs/${ownId}`);
        await grab(`/api/runs/${ownId}/results`);
        const leaks = seen.filter((t) => t.includes(US) || (who === none && t.includes(UK)));
        expect(leaks).toEqual([]);
        if (who === uk) expect(seen.some((t) => t.includes(UK))).toBe(true);
      }
    }, 60_000);
  });
});
