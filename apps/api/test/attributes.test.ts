import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { ModelDefinition, TokenScope } from "@quackui/shared";
import { attributesById } from "../src/access/attributes.ts";
import { rowAccess } from "../src/access/rows.ts";
import { loadConfig } from "../src/config.ts";
import { RunService } from "../src/runs/service.ts";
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

const D = (t: string, c: string) => `d:retail.main.${t}.${c}`;
const country = D("dim_customer", "country");
const category = D("dim_product", "category");
const qty = "m:retail.main.sales.quantity.sum";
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

describe.skipIf(!hasDb)("user attributes", () => {
  let app: SourcesApp;
  let model: string;
  let everyone: string;
  let report: string;
  let region: string;
  type U = { id: string; email: string; cookie: string };
  let ann: U; // editor
  let bob: U; // viewer
  let cat: U; // viewer without values

  const req = (path: string, init: RequestInit & { json?: unknown; cookie?: string } = {}) =>
    app.req(path, { cookie: app.admin, ...init });
  const body = async (p: Promise<Response>) => readJson(await p);

  async function user(role: "admin" | "editor" | "viewer"): Promise<U> {
    const email = `${role}-${crypto.randomUUID().slice(0, 8)}@x.io`;
    const r = await req("/api/users", {
      json: { email, displayName: email, role, password: "password-123" },
    });
    const { user: u } = await readJson(r);
    await settlePasswords(app.sql);
    return { id: u.id, email, cookie: (await app.login(email, "password-123")).cookie ?? "" };
  }
  const attribute = async (name: string, kind = "text", claim: string | null = null) => {
    const r = await req("/api/attributes", { json: { name, kind, claim } });
    const b = await readJson(r);
    if (r.status !== 201) throw new Error(JSON.stringify(b));
    return b.attribute.id as string;
  };
  const setValues = (u: U, attributeId: string, values: unknown[], cookie = app.admin) =>
    req(`/api/users/${u.id}/attributes/${attributeId}`, {
      method: "PUT",
      json: { values },
      cookie,
    });
  const valuesOf = async (u: U, attributeId: string) =>
    (await body(req(`/api/users/${u.id}/attributes`))).attributes.find(
      (a: { attributeId: string }) => a.attributeId === attributeId,
    ).values;
  const setRule = (groupId: string, rule: unknown, modelId = model) =>
    req(`/api/models/${modelId}/row-rules/${groupId}`, { method: "PUT", json: rule });
  const dropRule = (groupId: string) =>
    req(`/api/models/${model}/row-rules/${groupId}`, { method: "DELETE" });
  const query = (u: U, spec: unknown) =>
    req(`/api/models/${model}/query`, { json: { spec }, cookie: u.cookie });
  const countries = async (u: U) => {
    const r = await query(u, { dimensions: [country], measures: [qty] });
    const b = await readJson(r);
    if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(b)}`);
    return (b.rows as unknown[][]).map((x) => x[0]).sort();
  };
  const key = async (u: U) => (await rowAccess(app.sql, u.id, model)).accessKey;
  const audit = async (action: string) =>
    (
      await app.sql`SELECT actor_kind, target_name, details FROM audit_log
        WHERE action = ${action} ORDER BY id DESC`
    ).map((r: { details: unknown }) => ({
      ...r,
      details: typeof r.details === "string" ? JSON.parse(r.details) : r.details,
    }));

  async function createModel(
    name: string,
    path = "samples/retail.duckdb",
    edit: (d: ModelDefinition) => void = () => {},
  ) {
    const s = await sourceByPath(app, path);
    const d = await body(req("/api/models/draft", { json: { sources: [{ sourceId: s.id }] } }));
    const definition = reviewAll(d.definition);
    edit(definition);
    const r = await req("/api/models", {
      json: { name, sources: d.sources, definition },
    });
    const b = await readJson(r);
    if (r.status !== 201) throw new Error(JSON.stringify(b));
    return { id: b.model.id as string, definition: b.version?.definition as ModelDefinition };
  }

  beforeAll(async () => {
    app = await startSourcesApp({}, true, { jobs: true });
    await makeDb(join(app.dataDir, "big.duckdb"), [
      "CREATE TABLE transactions AS SELECT * FROM (VALUES (9007199254740990::BIGINT, 1.5::DOUBLE), (9007199254740991::BIGINT, 2.5::DOUBLE)) t(account, amount)",
    ]);
    await app.sources.run();
    everyone = await everyoneId(app);
    model = (await createModel("Retail")).id;
    await req(`/api/models/${model}/grants`, { method: "PUT", json: { groupIds: [everyone] } });
    ann = await user("editor");
    bob = await user("viewer");
    cat = await user("viewer");
    region = await attribute("Region");
    const folder = await sharedFolder(app);
    const r = await req("/api/reports", {
      json: {
        name: "Sales",
        modelId: model,
        folderId: folder,
        definition: { filters: [], blocks: [{ id: "t", type: "table", columns: [country, qty] }] },
      },
    });
    report = (await readJson(r)).report.id;
  }, 60_000);
  afterAll(() => app?.close());

  describe("administration", () => {
    test("only admins, by session or an admin-scoped token", async () => {
      const paths: [string, string, unknown?][] = [
        ["GET", "/api/attributes"],
        ["POST", "/api/attributes", { name: "Nope", kind: "text" }],
        ["PATCH", `/api/attributes/${region}`, { name: "Nope" }],
        ["DELETE", `/api/attributes/${region}`],
        ["GET", `/api/users/${ann.id}/attributes`],
        ["PUT", `/api/users/${ann.id}/attributes/${region}`, { values: ["UK"] }],
      ];
      for (const [method, path, json] of paths)
        expect((await req(path, { method, json, cookie: ann.cookie })).status).toBe(403);
      const token = async (cookie: string, scopes?: TokenScope[]) =>
        (await body(req("/api/tokens", { json: { name: "t", expiresInDays: 1, scopes }, cookie })))
          .secret as string;
      const call = (secret: string, [method, path, json]: (typeof paths)[number]) =>
        fetch(`${app.base}${path}`, {
          method,
          headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
          ...(json ? { body: JSON.stringify(json) } : {}),
        }).then((r) => r.status);
      const at = (i: number) => paths[i] as (typeof paths)[number];
      const [list, read, write] = [at(0), at(4), at(5)];
      const full = await token(app.admin);
      expect([await call(full, list), await call(full, write)]).toEqual([200, 200]);
      const reader = await token(app.admin, ["admin:read"]);
      expect([await call(reader, read), await call(reader, write)]).toEqual([200, 403]);
      const other = await token(app.admin, ["data:read"]);
      expect(await call(other, list)).toBe(403);
      const viewers = await token(ann.cookie, ["admin:read", "admin:write"]);
      expect([await call(viewers, read), await call(viewers, write)]).toEqual([403, 403]);
      await setValues(ann, region, []);
    });

    test("names are unique ignoring case, kinds are fixed, unknown ids are 404", async () => {
      const dup = await req("/api/attributes", { json: { name: "REGION", kind: "text" } });
      expect(dup.status).toBe(409);
      const other = await attribute("Other");
      const ren = await req(`/api/attributes/${other}`, {
        method: "PATCH",
        json: { name: "region" },
      });
      expect(ren.status).toBe(409);
      expect(
        (await req(`/api/attributes/${other}`, { method: "PATCH", json: { kind: "number" } }))
          .status,
      ).toBe(400);
      expect((await req(`/api/attributes/${other}`, { method: "DELETE" })).status).toBe(204);
      for (const id of [other, "nope"])
        expect((await req(`/api/attributes/${id}`, { method: "DELETE" })).status).toBe(404);
      expect((await setValues(ann, other, ["x"])).status).toBe(404);
      expect((await setValues({ ...ann, id: crypto.randomUUID() }, region, ["x"])).status).toBe(
        404,
      );
    });

    test("values are checked, canonical and audited only when they change", async () => {
      const count = async () => (await audit("user.attributes")).length;
      const n = await count();
      expect((await setValues(bob, region, ["UK", "Ireland", "UK"])).status).toBe(200);
      expect(await valuesOf(bob, region)).toEqual(["Ireland", "UK"]);
      expect((await setValues(bob, region, ["Ireland", "UK"])).status).toBe(200);
      expect(await count()).toBe(n + 1);
      const [e] = await audit("user.attributes");
      expect(e).toMatchObject({
        actor_kind: "user",
        target_name: bob.email,
        details: {
          attribute: "Region",
          changes: { values: { from: { valueCount: 0 }, to: { valueCount: 2 } } },
        },
      });
      for (const bad of [[""], [1], ["a\0"], ["\ud800"]])
        expect((await setValues(bob, region, bad)).status).toBe(400);
      const num = await attribute("Number", "number");
      for (const bad of ["abc", 1.5, 9007199254740992])
        expect((await setValues(bob, num, [bad])).status).toBe(400);
      expect(await valuesOf(bob, region)).toEqual(["Ireland", "UK"]);
      expect((await setValues(bob, region, [])).status).toBe(200);
      expect(await valuesOf(bob, region)).toEqual([]);
      expect(await count()).toBe(n + 2);
    });

    test("a mapped attribute is read-only but for removal; remapping clears everyone", async () => {
      const id = await attribute("Mapped");
      await setValues(bob, id, ["x"]);
      const patch = (json: unknown) => req(`/api/attributes/${id}`, { method: "PATCH", json });
      expect((await body(patch({ claim: "region" }))).attribute).toMatchObject({
        claim: "region",
        userCount: 0,
      });
      expect((await audit("attribute.update"))[0].details).toMatchObject({
        changes: { claim: { from: null, to: "region" } },
        usersCleared: 1,
      });
      const r = await setValues(bob, id, ["x"]);
      expect([r.status, (await readJson(r)).error.code]).toEqual([409, "attribute_mapped"]);
      const seed = () =>
        app.sql`INSERT INTO user_attribute_values (attribute_id, user_id, vals, issuer, client_id)
          VALUES (${id}, ${bob.id}, '["y"]'::jsonb, 'https://i', 'c')`;
      await seed();
      // Same claim: nothing is cleared.
      expect((await body(patch({ name: "Mapped2", claim: "region" }))).attribute.userCount).toBe(1);
      expect((await setValues(bob, id, [])).status).toBe(200);
      expect(await valuesOf(bob, id)).toEqual([]);
      for (const claim of ["area", null]) {
        if ((await attributesById(app.sql)).get(id)?.claim) await seed();
        expect((await body(patch({ claim }))).attribute.userCount).toBe(0);
      }
      await req(`/api/attributes/${id}`, { method: "DELETE" });
    });
  });

  test("editing an attribute and setting the editor's own values can't deadlock", async () => {
    const other = await user("admin");
    const boss = await user("admin");
    const id = await attribute("Contended");
    for (let i = 0; i < 10; i++) {
      // Another admin last edited it, so the edit writes a new `updated_by`.
      await req(`/api/attributes/${id}`, {
        method: "PATCH",
        json: { name: `Contended ${i}` },
        cookie: other.cookie,
      });
      const [a, b] = await Promise.all([
        req(`/api/attributes/${id}`, {
          method: "PATCH",
          json: { name: `Contended ${i}b` },
          cookie: boss.cookie,
        }),
        setValues(boss, id, [`v${i}`], boss.cookie),
      ]);
      expect([a.status, b.status]).toEqual([200, 200]);
    }
  });

  describe("rules", () => {
    test("a condition needs an existing attribute of the same kind, and one form", async () => {
      const num = [...(await attributesById(app.sql)).values()].find((a) => a.kind === "number");
      for (const c of [
        { dimension: country, attribute: crypto.randomUUID() },
        { dimension: country, attribute: num?.id },
        { dimension: country, attribute: region, values: [UK] },
      ])
        expect((await setRule(everyone, { conditions: [c] })).status).toBe(400);
      expect(
        (
          await setRule(everyone, {
            unrestricted: true,
            conditions: [{ dimension: country, values: [UK] }],
          })
        ).status,
      ).toBe(400);
    });

    test("each user sees the rows of their own values", async () => {
      const b = await body(
        setRule(everyone, { conditions: [{ dimension: country, attribute: region }] }),
      );
      expect(b.rules[0].conditions[0]).toMatchObject({ attribute: region, kind: "text" });
      expect((await audit("model.row_rule_save"))[0].details.changes.rule.to).toMatchObject({
        conditions: [{ attribute: "Region", attributeId: region }],
      });
      const on = await req(`/api/models/${model}/row-security`, {
        method: "PUT",
        json: { enabled: true },
      });
      expect(on.status).toBe(200);
      await setValues(ann, region, [UK]);
      await setValues(bob, region, [US, UK]);
      expect(await countries(ann)).toEqual([UK]);
      expect(await countries(bob)).toEqual([UK, US]);
      expect(await countries(cat)).toEqual([]);
      // Values that match nothing show nothing.
      await setValues(cat, region, ["Nowhere"]);
      expect(await countries(cat)).toEqual([]);
      await setValues(cat, region, []);
      const p = await body(req(`/api/models/${model}/row-security/preview?userId=${cat.id}`));
      expect(p).toMatchObject({
        scope: "none",
        missingAttributes: [{ id: region, name: "Region" }],
      });
      const list = (await body(req("/api/attributes"))).attributes;
      expect(list.find((a: { id: string }) => a.id === region)).toMatchObject({
        userCount: 2,
        models: [{ id: model, name: "Retail" }],
      });
    });

    test("a change applies to the next query, not a cached result, and to the key", async () => {
      await setValues(ann, region, [UK]);
      expect(await countries(ann)).toEqual([UK]);
      const [a, b] = [await key(ann), await key(bob)];
      await setValues(ann, region, [US]);
      expect(await countries(ann)).toEqual([US]);
      expect(await key(ann)).not.toBe(a);
      expect(await key(bob)).toBe(b);
      // Same values in another order: the same key as bob.
      await setValues(ann, region, [UK, US]);
      expect(await key(ann)).toBe(b);
      await setValues(ann, region, [UK]);
      expect(await key(ann)).toBe(a);
      // An attribute no rule uses changes nothing.
      const spare = await attribute("Spare");
      await setValues(ann, spare, ["x"]);
      expect(await key(ann)).toBe(a);
      await req(`/api/attributes/${spare}`, { method: "DELETE" });
    });

    test("a rule missing one value gives no rows, and other rules still apply", async () => {
      const dept = await attribute("Department");
      await setRule(everyone, {
        conditions: [
          { dimension: country, values: [UK] },
          { dimension: category, attribute: dept },
        ],
      });
      expect(await countries(ann)).toEqual([]);
      const g = (await body(req("/api/groups", { json: { name: "US fixed" } }))).group.id;
      await req(`/api/groups/${g}/members`, { json: { userId: ann.id } });
      await setRule(g, { conditions: [{ dimension: country, values: [US] }] });
      expect(await countries(ann)).toEqual([US]);
      expect((await rowAccess(app.sql, ann.id, model)).missingAttributes).toEqual([dept]);
      // An unrestricted group ignores missing attributes.
      await setRule(g, { unrestricted: true });
      expect((await rowAccess(app.sql, ann.id, model)).scope).toBe("unrestricted");
      await req(`/api/groups/${g}`, { method: "DELETE" });
      await setRule(everyone, { conditions: [{ dimension: country, attribute: region }] });
      await req(`/api/attributes/${dept}`, { method: "DELETE" });
    });

    test("without a value, open reference data is not listed either", async () => {
      const ref = "retail.main.dim_product";
      const r = await req(`/api/models/${model}/row-security`, {
        method: "PUT",
        json: { openTables: [ref] },
      });
      expect(r.status).toBe(200);
      const none = await readJson(await query(cat, { dimensions: [category] }));
      expect(none.rows).toEqual([]);
      await req(`/api/models/${model}/row-security`, { method: "PUT", json: { openTables: [] } });
    });

    test("doubtful stored values give no rows", async () => {
      await setValues(ann, region, [UK]);
      const set = (vals: string) =>
        app.sql`UPDATE user_attribute_values SET vals = ${vals}::text::jsonb
          WHERE attribute_id = ${region} AND user_id = ${ann.id}`;
      for (const bad of ["[1]", '["United Kingdom", 1]', '[""]']) {
        await set(bad);
        expect(await countries(ann)).toEqual([]);
      }
      await set(JSON.stringify([UK]));
      // Values of another source than the attribute's present one.
      await app.sql`UPDATE user_attribute_values SET issuer = 'https://i', client_id = 'c'
        WHERE attribute_id = ${region} AND user_id = ${ann.id}`;
      expect(await countries(ann)).toEqual([]);
      await app.sql`UPDATE user_attribute_values SET issuer = NULL, client_id = NULL
        WHERE attribute_id = ${region} AND user_id = ${ann.id}`;
      expect(await countries(ann)).toEqual([UK]);
    });

    test("an attribute in use can't be deleted, and a vanished one drops the rule", async () => {
      const r = await req(`/api/attributes/${region}`, { method: "DELETE" });
      const b = await readJson(r);
      expect([r.status, b.error.code]).toEqual([409, "attribute_in_use"]);
      expect(b.error.details.uses).toEqual([{ model: "Retail", group: "Everyone" }]);
      // Also while the model's row security is off.
      const security = (enabled: boolean) =>
        req(`/api/models/${model}/row-security`, { method: "PUT", json: { enabled } });
      await security(false);
      expect((await req(`/api/attributes/${region}`, { method: "DELETE" })).status).toBe(409);
      await security(true);
      const gone = await attribute("Gone");
      await setValues(ann, gone, [UK]);
      await setRule(everyone, { conditions: [{ dimension: country, attribute: gone }] });
      expect(await countries(ann)).toEqual([UK]);
      await app.sql`DELETE FROM user_attributes WHERE id = ${gone}`;
      expect(await countries(ann)).toEqual([]);
      await setRule(everyone, { conditions: [{ dimension: country, attribute: region }] });
    });

    test("a rule save and the attribute's deletion can't both succeed", async () => {
      for (let i = 0; i < 5; i++) {
        const id = await attribute(`Race ${i}`);
        const [save, del] = await Promise.all([
          setRule(everyone, { conditions: [{ dimension: country, attribute: id }] }),
          req(`/api/attributes/${id}`, { method: "DELETE" }),
        ]);
        expect([save.status === 200, del.status === 204].filter(Boolean)).toHaveLength(1);
        await setRule(everyone, { conditions: [{ dimension: country, attribute: region }] });
        await req(`/api/attributes/${id}`, { method: "DELETE" });
      }
    });

    test("renaming keeps rules working", async () => {
      await req(`/api/attributes/${region}`, { method: "PATCH", json: { name: "Sales region" } });
      expect(await countries(ann)).toEqual([UK]);
      await req(`/api/attributes/${region}`, { method: "PATCH", json: { name: "Region" } });
    });

    test("a model save to another kind than the attribute's is refused even if confirmed", async () => {
      const cur = await body(req(`/api/models/${model}`));
      const definition = structuredClone(cur.version.definition) as ModelDefinition;
      const d = definition.dimensions.find((x) => x.id === country);
      const other = definition.dimensions.find(
        (x) => x.table.table === "dim_customer" && x.kind !== "text",
      );
      if (!d || !other) throw new Error("no dimension");
      d.column = other.column;
      d.kind = other.kind;
      const r = await req(`/api/models/${model}`, {
        method: "PUT",
        json: {
          name: cur.model.name,
          sources: cur.version.sources.map((s: { alias: string; sourceId: string }) => ({
            alias: s.alias,
            sourceId: s.sourceId,
          })),
          definition,
          expectedVersion: cur.model.currentVersion,
          confirmRowRules: [country],
        },
      });
      const b = await readJson(r);
      expect([r.status, b.error.code]).toEqual([409, "row_rule_conflict"]);
      expect(b.error.message).toContain("Everyone");
    });

    test("neighbouring large integers are told apart", async () => {
      const big = await createModel("Big", "big.duckdb", (d) => {
        const table = d.tables[0]?.ref;
        if (!table) throw new Error("no table");
        if (!d.dimensions.some((x) => x.column === "account"))
          d.dimensions.push({
            id: `d:${table.alias}.${table.schema}.${table.table}.account`,
            label: "Account",
            table,
            column: "account",
            kind: "number",
          });
      });
      await req(`/api/models/${big.id}/grants`, { method: "PUT", json: { groupIds: [everyone] } });
      const def = (await body(req(`/api/models/${big.id}`))).version.definition as ModelDefinition;
      const account = def.dimensions.find((x) => x.column === "account");
      if (!account) throw new Error("no account dimension");
      const id = await attribute("Account", "number");
      const rule = await setRule(
        everyone,
        { conditions: [{ dimension: account.id, attribute: id }] },
        big.id,
      );
      expect(rule.status).toBe(200);
      await req(`/api/models/${big.id}/row-security`, { method: "PUT", json: { enabled: true } });
      await setValues(ann, id, [9007199254740991]);
      const r = await req(`/api/models/${big.id}/query`, {
        json: { spec: { dimensions: [account.id] } },
        cookie: ann.cookie,
      });
      expect((await readJson(r)).rows).toHaveLength(1);
      const n = await req(`/api/models/${big.id}/query`, {
        json: { spec: { dimensions: [account.id] } },
      });
      expect((await readJson(n)).rows).toHaveLength(2);
    });
  });

  describe("runs", () => {
    const finished = (id: string) =>
      until(async () => {
        const { run } = await body(req(`/api/runs/${id}`));
        return run.status !== "queued" && run.status !== "running" ? run : null;
      });
    const results = (id: string, u?: U) =>
      body(req(`/api/runs/${id}/results`, u ? { cookie: u.cookie } : {}));

    test("run data follows the starter's values, exports included", async () => {
      await setValues(ann, region, [UK]);
      await setValues(bob, region, [US]);
      const r = await req(`/api/reports/${report}/runs`, {
        json: { answers: {} },
        cookie: ann.cookie,
      });
      const id = (await readJson(r)).run.id;
      expect((await finished(id)).status).toBe("succeeded");
      const own = await results(id, ann);
      expect(own.results[0].result.rows.map((x: unknown[]) => x[0])).toEqual([UK]);
      const exported = (u: U) =>
        req(`/api/runs/${id}/export`, { json: { format: "csv", blockId: "t" }, cookie: u.cookie });
      expect((await exported(ann)).status).toBe(200);
      expect((await results(id, bob)).results ?? []).toEqual([]);
      expect((await exported(bob)).status).not.toBe(200);
      // Revoked after the run: its data is no longer theirs. Restored: it is again.
      await setValues(ann, region, []);
      expect((await results(id, ann)).results ?? []).toEqual([]);
      expect((await exported(ann)).status).not.toBe(200);
      await setValues(ann, region, [UK]);
      expect((await results(id, ann)).results).toHaveLength(1);
      // Another user with the same values holds the same rows.
      await setValues(bob, region, [UK]);
      expect((await results(id, bob)).results).toHaveLength(1);
    });

    test("a queued run uses the values the owner has when it starts", async () => {
      await setValues(ann, region, [UK]);
      const service = new RunService(app.sql, loadConfig({}).runs, {
        loadPinned: (as, m) => app.queries.loadPinned(as, m),
        prepare: (loaded, spec, asOf) => app.queries.prepare(loaded, spec, asOf),
      });
      const [r] = await app.sql`
        INSERT INTO report_runs (report_id, report_name, trigger, status, definition, report_revision,
          model_id, answers, run_as, requested_by)
        SELECT id, name, 'manual', 'queued', definition, revision, model_id, '{}'::jsonb, ${ann.id}, ${ann.id}
        FROM reports WHERE id = ${report} RETURNING id`;
      await setValues(ann, region, [US]);
      await service.execute(r.id);
      const res = await results(r.id, ann);
      expect(res.results[0].result.rows.map((x: unknown[]) => x[0])).toEqual([US]);
    });
  });
});
