import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { MASK, type ModelDefinition } from "@quackui/shared";
import { makeDb } from "../../../packages/query/test/fixtures.ts";
import { dataRestricted } from "../src/access/columns.ts";
import { rowAccess } from "../src/access/rows.ts";
import {
  alert,
  type DeliveryApp,
  definition as deliveryDefinition,
  startDeliveryApp,
  until,
  WRITE,
} from "./delivery-fixture.ts";
import {
  everyoneId,
  reviewAll,
  type SourcesApp,
  sharedFolder,
  startSourcesApp,
} from "./fixtures.ts";
import { hasDb, readJson, settlePasswords } from "./harness.ts";

const D = (t: string, c: string) => `d:hr.main.${t}.${c}`;
const email = D("people", "email");
const team = D("people", "team");
const salary = "m:hr.main.pay.salary.sum";
const days = "m:hr.main.pay.days.sum";
const net = "mc:net";
const domain = "mc:domain";
// biome-ignore lint/suspicious/noExplicitAny: test JSON
type Any = any;
type U = { id: string; cookie: string };

describe.skipIf(!hasDb)("column-level security", () => {
  let app: SourcesApp;
  let source: string;
  let model: string;
  let folder: string;
  let report: string;
  let everyone: string;
  let hr: string;
  let boss: U; // editor in HR
  let boss2: U; // viewer in HR
  let staff: U; // editor, Everyone only
  let staff2: U; // viewer, Everyone only

  const req = (path: string, init: RequestInit & { json?: unknown; cookie?: string } = {}) =>
    app.req(path, init);
  const body = async (p: Promise<Response>) => readJson(await p);
  const admin = () => app.admin;
  async function user(role: "admin" | "editor" | "viewer"): Promise<U> {
    const mail = `${role}-${crypto.randomUUID().slice(0, 8)}@x.io`;
    const r = await req("/api/users", {
      json: { email: mail, displayName: mail, role, password: "password-123" },
      cookie: admin(),
    });
    const { user: u } = await readJson(r);
    await settlePasswords(app.sql);
    return { id: u.id, cookie: (await app.login(mail, "password-123")).cookie ?? "" };
  }
  async function group(name: string, members: U[]): Promise<string> {
    const id = (await body(req("/api/groups", { json: { name }, cookie: admin() }))).group.id;
    for (const m of members)
      await req(`/api/groups/${id}/members`, { json: { userId: m.id }, cookie: admin() });
    return id;
  }
  type Grants = Record<string, "full" | "masked"> | null;
  const protect = (table: string, column: string, grants: Grants, cookie = admin()) =>
    req(`/api/sources/${source}/column-security`, {
      method: "PUT",
      json: {
        schema: "main",
        table,
        column,
        grants: grants && Object.entries(grants).map(([groupId, level]) => ({ groupId, level })),
      },
      cookie,
    });
  const security = () =>
    body(req(`/api/sources/${source}/column-security`, { cookie: admin() })) as Promise<Any>;
  const query = (u: { cookie: string }, spec: unknown) =>
    req(`/api/models/${model}/query`, { json: { spec }, cookie: u.cookie });
  const answer = async (u: { cookie: string }, spec: unknown) => {
    const r = await query(u, spec);
    const b = await readJson(r);
    return r.status === 200 ? b : { status: r.status, ...b.error };
  };
  const detail = (u: { cookie: string }, path = "") =>
    body(req(`/api/models/${model}${path}`, { cookie: u.cookie })) as Promise<Any>;
  const key = async (u: U) => (await rowAccess(app.sql, u.id, model)).accessKey;
  const reportBody = (over: object = {}) => ({
    name: `R ${crypto.randomUUID().slice(0, 6)}`,
    modelId: model,
    folderId: folder,
    ...WRITE,
    definition: {
      filters: [],
      blocks: [
        { id: "s", type: "table", title: "Pay", columns: [team, salary] },
        { id: "d", type: "table", title: "Days", columns: [team, days] },
      ],
    },
    ...over,
  });
  const run = async (u: U, id = report) => {
    const r = await req(`/api/reports/${id}/runs`, { json: { answers: {} }, cookie: u.cookie });
    const runId = (await readJson(r)).run.id as string;
    await until(async () => {
      const x = (await body(req(`/api/runs/${runId}`, { cookie: admin() }))).run;
      return x.status !== "queued" && x.status !== "running";
    });
    return runId;
  };

  beforeAll(async () => {
    app = await startSourcesApp({}, false, { jobs: true });
    await makeDb(join(app.dataDir, "hr.duckdb"), [
      "CREATE TABLE people (id INTEGER PRIMARY KEY, email VARCHAR UNIQUE, team VARCHAR)",
      "INSERT INTO people VALUES (1, 'secret-a@x.io', 'Ops'), (2, 'secret-b@x.io', 'Dev')",
      "CREATE TABLE pay (person_id INTEGER REFERENCES people(id), salary INTEGER, days INTEGER)",
      "INSERT INTO pay VALUES (1, 111111, 5), (2, 222222, 7)",
    ]);
    await app.sources.run();
    const { sources } = await body(req("/api/sources", { cookie: admin() }));
    source = sources[0].id;
    const d = await body(
      req("/api/models/draft", { json: { sources: [{ sourceId: source }] }, cookie: admin() }),
    );
    const definition = reviewAll(d.definition) as ModelDefinition;
    definition.calculations = [
      { id: net, label: "Net", role: "measure", formula: `[${salary}] - 1` },
      { id: domain, label: "Domain", role: "dimension", formula: `upper([${email}])` },
    ];
    const made = await body(
      req("/api/models", {
        json: { name: "HR", sources: d.sources, definition, ...WRITE },
        cookie: admin(),
      }),
    );
    model = made.model.id;
    everyone = await everyoneId(app);
    await req(`/api/models/${model}/grants`, {
      method: "PUT",
      json: { groupIds: [everyone] },
      cookie: admin(),
    });
    boss = await user("editor");
    boss2 = await user("viewer");
    staff = await user("editor");
    staff2 = await user("viewer");
    hr = await group("HR", [boss, boss2]);
    folder = await sharedFolder(app);
    report = (await body(req("/api/reports", { json: reportBody(), cookie: admin() }))).report.id;
  }, 60_000);
  afterAll(() => app?.close());
  afterEach(async () => {
    for (const p of (await security()).protections) await protect(p.table, p.column, null);
  });

  describe("administration", () => {
    test("only admins", async () => {
      const path = `/api/sources/${source}/column-security`;
      expect((await req(path, { cookie: staff.cookie })).status).toBe(403);
      expect((await protect("pay", "salary", {}, staff.cookie)).status).toBe(403);
      const preview = `${path}/preview?userId=${staff.id}`;
      expect((await req(preview, { cookie: staff.cookie })).status).toBe(403);
    });

    test("validation", async () => {
      expect((await protect("pay", "nope", {})).status).toBe(400);
      expect((await protect("pay", "salary", { [crypto.randomUUID()]: "full" })).status).toBe(404);
      const path = `/api/sources/${crypto.randomUUID()}/column-security`;
      expect((await req(path, { cookie: admin() })).status).toBe(404);
      expect((await req("/api/sources/x/column-security", { cookie: admin() })).status).toBe(404);
      const twice = await req(`/api/sources/${source}/column-security`, {
        method: "PUT",
        json: {
          schema: "main",
          table: "pay",
          column: "salary",
          grants: [
            { groupId: hr, level: "full" },
            { groupId: hr, level: "masked" },
          ],
        },
        cookie: admin(),
      });
      expect(twice.status).toBe(400);
    });

    test("protections list their grants and models; only real changes bump the revision", async () => {
      const before = (await security()).policyRevision;
      const r = await readJson(await protect("pay", "salary", { [hr]: "full" }));
      expect(r).toMatchObject({
        policyRevision: before + 1,
        protections: [
          {
            schema: "main",
            table: "pay",
            column: "salary",
            grants: [{ groupId: hr, groupName: "HR", level: "full" }],
            missing: false,
            models: ["HR"],
          },
        ],
      });
      await protect("pay", "salary", { [hr]: "full" });
      expect((await security()).policyRevision).toBe(before + 1);
      await protect("pay", "salary", { [hr]: "masked" });
      expect((await security()).policyRevision).toBe(before + 2);
      await protect("pay", "salary", null);
      await protect("pay", "salary", null);
      expect(await security()).toMatchObject({ policyRevision: before + 3, protections: [] });
    });

    test("changes are audited, and saving the same grants is not", async () => {
      const put = (grants: Any) =>
        req(`/api/sources/${source}/column-security`, {
          method: "PUT",
          json: { schema: "main", table: "pay", column: "salary", grants },
          cookie: admin(),
        });
      const count = async () =>
        (
          await app.sql`SELECT details FROM audit_log
            WHERE action = 'source.column_security' AND target_id = ${source} ORDER BY id DESC`
        ).map((r: Any) => (typeof r.details === "string" ? JSON.parse(r.details) : r.details));
      await put(null);
      const n = (await count()).length;
      await put([]);
      await put([]);
      const entries = await count();
      expect(entries.length).toBe(n + 1);
      expect(entries[0].column).toEndWith("pay.salary");
      expect(entries[0].changes).toEqual({
        protected: { from: false, to: true },
        grants: { from: null, to: [] },
      });
    });

    test("a change based on an older revision is refused", async () => {
      const put = (expectedRevision: number) =>
        req(`/api/sources/${source}/column-security`, {
          method: "PUT",
          json: { schema: "main", table: "pay", column: "salary", grants: [], expectedRevision },
          cookie: admin(),
        });
      const now = (await security()).policyRevision;
      expect((await put(now)).status).toBe(200);
      const r = await put(now);
      expect(r.status).toBe(409);
      expect((await readJson(r)).error.code).toBe("stale_revision");
    });

    test("preview shows a user's effective columns, highest level first", async () => {
      await protect("pay", "salary", { [hr]: "full", [everyone]: "masked" });
      await protect("people", "email", { [hr]: "masked" });
      const preview = (u: U) =>
        body(
          req(`/api/sources/${source}/column-security/preview?userId=${u.id}`, {
            cookie: admin(),
          }),
        );
      const s = { schema: "main", table: "pay", column: "salary" };
      const e = { schema: "main", table: "people", column: "email" };
      expect(await preview(boss)).toEqual({ userId: boss.id, hidden: [], masked: [e] });
      expect(await preview(staff)).toEqual({ userId: staff.id, hidden: [e], masked: [s] });
      const other = await user("admin");
      expect(await preview(other)).toEqual({ userId: other.id, hidden: [], masked: [] });
    });

    test("deleting a group removes its grants and bumps the revision", async () => {
      const temp = await group("Temp", [staff]);
      await protect("pay", "salary", { [temp]: "full" });
      const before = (await security()).policyRevision;
      expect((await answer(staff, { measures: [salary] })).rows).toEqual([[333333]]);
      await req(`/api/groups/${temp}`, { method: "DELETE", cookie: admin() });
      expect((await security()).policyRevision).toBe(before + 1);
      expect((await answer(staff, { measures: [salary] })).code).toBe("invalid_query");
    });

    test("a protection whose column is gone blocks model saves", async () => {
      await app.sql`INSERT INTO column_protections (source_id, schema_name, table_name, column_name)
        VALUES (${source}, 'main', 'pay', 'old_salary')`;
      const cur = await detail({ cookie: admin() });
      const save = () =>
        req(`/api/models/${model}`, {
          method: "PUT",
          json: {
            name: "HR",
            sources: cur.version.sources.map((s: Any) => ({
              alias: s.alias,
              sourceId: s.sourceId,
            })),
            definition: cur.version.definition,
            expectedVersion: cur.model.currentVersion,
            ...WRITE,
          },
          cookie: admin(),
        });
      const r = await save();
      expect(r.status).toBe(409);
      const e = (await readJson(r)).error;
      expect(e.code).toBe("column_protection_conflict");
      expect(e.message).toContain("old_salary");
      expect((await security()).protections[0]).toMatchObject({ missing: true });
      // Meanwhile a renamed column's values aren't given away as statistics.
      const s = await body(req(`/api/sources/${source}`, { cookie: staff.cookie }));
      expect(s.stats.columns).toEqual({});
      expect(s.catalog.tables.every((t: Any) => t.rowCount === undefined)).toBe(true);
      await protect("pay", "old_salary", null);
      expect((await save()).status).toBe(200);
    });
  });

  describe("queries", () => {
    test("hidden is unknown; the next request follows grants and membership", async () => {
      await protect("pay", "salary", { [hr]: "full" });
      const unknown = async (id: string) => {
        const a = await answer(staff, { measures: [id] });
        return [a.status, a.code, a.details.problems[0].code];
      };
      for (const id of [salary, `${salary.replace(".sum", "")}.avg`, net, "m:nope"])
        expect(await unknown(id)).toEqual([400, "invalid_query", "unknown_field"]);
      expect((await answer(boss, { measures: [salary] })).rows).toEqual([[333333]]);
      expect((await answer({ cookie: admin() }, { measures: [salary] })).rows).toEqual([[333333]]);
      await req(`/api/groups/${hr}/members`, { json: { userId: staff.id }, cookie: admin() });
      expect((await answer(staff, { measures: [salary] })).rows).toEqual([[333333]]);
      await req(`/api/groups/${hr}/members/${staff.id}`, { method: "DELETE", cookie: admin() });
      expect((await answer(staff, { measures: [salary] })).code).toBe("invalid_query");
    });

    test("masked values never come from another user's cached result", async () => {
      await protect("people", "email", { [everyone]: "masked", [hr]: "full" });
      const spec = { dimensions: [email], measures: [days] };
      expect((await answer(boss, spec)).rows).toHaveLength(2);
      const m = await answer(staff, spec);
      expect(m.rows).toEqual([[null, 12]]);
      expect(m.columns[0].masked).toBe(true);
      expect((await answer(staff2, spec)).cached).toBe(true);
      expect(JSON.stringify(m)).not.toContain("secret-");
      expect((await answer(boss, spec)).rows).toHaveLength(2);
      // A value list, and a calculation over it.
      expect((await answer(staff, { dimensions: [domain] })).rows).toEqual([[null]]);
    });

    test("detail rows mask masked columns and refuse hidden ones", async () => {
      await protect("people", "email", { [everyone]: "masked", [hr]: "full" });
      await protect("pay", "salary", { [hr]: "full" });
      const spec = { dimensions: [email], measures: [days], detail: { measure: days } };
      const full = await answer(boss, spec);
      expect(full.rows.length).toBeGreaterThan(0);
      expect(full.rows.some((r: unknown[]) => r[0] !== null)).toBe(true);
      const m = await answer(staff, spec);
      expect(m.rows.length).toBe(full.rows.length);
      expect(m.rows.every((r: unknown[]) => r[0] === null)).toBe(true);
      expect(m.columns[0].masked).toBe(true);
      expect(JSON.stringify(m)).not.toContain("secret-");
      const hidden = await answer(staff, {
        dimensions: [team],
        measures: [salary],
        detail: { measure: days },
      });
      expect([hidden.status, hidden.code, hidden.details.problems[0].code]).toEqual([
        400,
        "invalid_query",
        "unknown_field",
      ]);
    });

    test("a masked filter fails only its own query of a batch", async () => {
      await protect("pay", "salary", { [everyone]: "masked" });
      const filters = [{ field: salary, op: "gt", values: [1000] }];
      expect(await answer(staff, { measures: [salary], filters })).toMatchObject({
        status: 403,
        code: "column_masked",
      });
      const r = await body(
        req(`/api/models/${model}/query/batch`, {
          json: {
            expectedModelVersion: (await detail(staff)).model.currentVersion,
            specs: [{ measures: [salary], filters }, { measures: [days] }],
          },
          cookie: staff.cookie,
        }),
      );
      expect(r.outcomes[0].error.code).toBe("column_masked");
      expect(r.outcomes[1].result.rows).toEqual([[12]]);
    });

    test("a row rule on a hidden column still limits rows without showing its values", async () => {
      await req(`/api/models/${model}/row-rules/${everyone}`, {
        method: "PUT",
        json: { conditions: [{ dimension: email, values: ["secret-a@x.io"] }] },
        cookie: admin(),
      });
      const set = (enabled: boolean) =>
        req(`/api/models/${model}/row-security`, {
          method: "PUT",
          json: { enabled },
          cookie: admin(),
        });
      await set(true);
      await protect("people", "email", {});
      try {
        const a = await answer(staff, { measures: [days] });
        expect(a.rows).toEqual([[5]]);
        expect(a.params).toEqual([MASK]);
        expect(a.sql).not.toContain("email");
        const p = await body(
          req(`/api/models/${model}/query/sql`, {
            json: { spec: { measures: [days] } },
            cookie: staff.cookie,
          }),
        );
        expect(p.sql).toBeString();
        expect(JSON.stringify(p)).not.toMatch(/secret-a|email/);
        expect((await answer({ cookie: admin() }, { measures: [days] })).rows).toEqual([[12]]);
      } finally {
        await set(false);
      }
    });
  });

  describe("responses", () => {
    test("hidden names and values are in no model or source response", async () => {
      await protect("pay", "salary", { [hr]: "full" });
      const cur = (await detail(staff)).model.currentVersion;
      for (const path of ["", `/versions/${cur}`, "/versions/1"]) {
        const text = JSON.stringify(await detail(staff, path));
        expect(text).not.toMatch(/salary/i);
        expect(text).not.toContain(net);
        expect(JSON.stringify(await detail(boss, path))).toContain(salary);
      }
      expect(JSON.stringify(await detail(staff))).not.toContain("inference");
      expect((await detail(staff)).columnScope).toEqual({ masked: [] });
      expect((await detail(boss)).columnScope).toBeUndefined();
      const s = await body(req(`/api/sources/${source}`, { cookie: staff.cookie }));
      expect(JSON.stringify(s)).not.toMatch(/salary|111111|222222/);
      expect(JSON.stringify(s)).toContain("days");
    });

    test("keys that name a hidden column go with it, on both sides", async () => {
      await protect("people", "id", {});
      const s = await body(req(`/api/sources/${source}`, { cookie: staff.cookie }));
      const t = (n: string) => s.catalog.tables.find((x: Any) => x.name === n);
      expect(t("people").primaryKey).toBeNull();
      expect(t("pay").foreignKeys).toEqual([]);
      // Joins over it still work.
      const a = await answer(staff, { dimensions: [team], measures: [days] });
      expect(a.rows).toEqual([
        ["Dev", 7],
        ["Ops", 5],
      ]);
    });

    test("masked columns keep their name and lose their statistics", async () => {
      await protect("people", "email", { [everyone]: "masked" });
      const d = await detail(staff);
      expect(d.columnScope.masked).toEqual([email, domain].sort());
      const s = await body(req(`/api/sources/${source}`, { cookie: staff.cookie }));
      expect(JSON.stringify(s.catalog)).toContain("email");
      expect(JSON.stringify(s.stats)).not.toContain("email");
    });
  });

  describe("reports", () => {
    const save = async (u: U, definition: Any) => {
      const cur = (await body(req(`/api/reports/${report}`, { cookie: u.cookie }))).report;
      return req(`/api/reports/${report}`, {
        method: "PUT",
        json: {
          name: cur.name,
          revision: cur.revision,
          definition: definition(structuredClone(cur.definition)),
          ...WRITE,
        },
        cookie: u.cookie,
      });
    };

    test("editors keep hidden fields a report has, and can't add others", async () => {
      await protect("pay", "salary", { [hr]: "full" });
      await protect("people", "email", { [hr]: "full" });
      const got = await body(req(`/api/reports/${report}`, { cookie: staff.cookie }));
      expect(JSON.stringify(got.report.definition)).toContain(salary);
      expect((await save(staff, (d: Any) => d)).status).toBe(200);
      const add = (field: string) => (d: Any) => {
        d.blocks[1].columns = [...d.blocks[1].columns, { field }];
        return d;
      };
      const r = await save(staff, add(email));
      expect(r.status).toBe(400);
      expect((await readJson(r)).error.details.problems[0]).toMatchObject({
        code: "unknown_field",
        itemId: email,
      });
      expect((await save(staff, add(`${email}~max`))).status).toBe(400);
      const titled = (d: Any) => {
        d.blocks[1].title = email;
        return d;
      };
      expect((await save(staff, titled)).status).toBe(200);
      // A title isn't a use, so it doesn't let the field in.
      expect((await save(staff, add(email))).status).toBe(400);
      const calc = (d: Any) => ({
        ...d,
        calculations: [{ id: "rc:x", label: "X", role: "dimension", formula: `upper([${email}])` }],
      });
      expect((await save(staff, calc)).status).toBe(400);
      const made = await req("/api/reports", { json: reportBody(), cookie: staff.cookie });
      expect(made.status).toBe(400);
    });

    test("restoring a revision can't bring back a field hidden from the restorer", async () => {
      await protect("people", "email", { [hr]: "full" });
      const made = await body(req("/api/reports", { json: reportBody(), cookie: admin() }));
      const id = made.report.id as string;
      const put = async (rev: number, columns: string[]) =>
        req(`/api/reports/${id}`, {
          method: "PUT",
          json: {
            name: made.report.name,
            revision: rev,
            ...WRITE,
            definition: { filters: [], blocks: [{ id: "s", type: "table", columns }] },
          },
          cookie: admin(),
        });
      expect((await put(1, [team, email])).status).toBe(200);
      expect((await put(2, [team])).status).toBe(200);
      const restore = (u: { cookie: string }) =>
        req(`/api/reports/${id}/revisions/2/restore`, {
          json: { baseRevision: 3 },
          cookie: u.cookie,
        });
      const refused = await restore(staff);
      expect(refused.status).toBe(400);
      expect((await readJson(refused)).error.details.problems[0]).toMatchObject({
        code: "unknown_field",
        itemId: email,
      });
      const after = await body(req(`/api/reports/${id}`, { cookie: admin() }));
      expect(after.report.revision).toBe(3);
      expect((await restore({ cookie: admin() })).status).toBe(200);
    });

    test("exports mask, and drafts can't add hidden fields", async () => {
      await protect("pay", "salary", { [everyone]: "masked" });
      const exp = (json: object) =>
        req(`/api/reports/${report}/export`, { json, cookie: staff.cookie });
      const csv = await exp({ format: "csv", blockId: "s" });
      expect(csv.status).toBe(200);
      const text = await csv.text();
      expect(text).toContain(`Dev,${MASK}`);
      expect(text).not.toMatch(/111111|222222/);
      expect(decodeURIComponent(csv.headers.get("x-quackui-export-notices") ?? "")).toContain(
        "columns_masked",
      );
      expect((await exp({ format: "xlsx" })).status).toBe(200);
      await protect("people", "email", {});
      const def = reportBody().definition as Any;
      def.blocks[1].columns = [email];
      const draft = await exp({ format: "csv", blockId: "d", definition: def });
      expect(draft.status).toBe(400);
    });
  });

  describe("runs", () => {
    test("a run reads as its user, and only equal access reads it", async () => {
      await protect("pay", "salary", { [hr]: "full" });
      const id = await run(boss);
      const mine = await body(req(`/api/runs/${id}/results`, { cookie: boss2.cookie }));
      expect(JSON.stringify(mine)).toContain("111111");
      const other = (await body(req(`/api/runs/${id}`, { cookie: staff.cookie }))).run;
      expect([other.dataWithheld, other.labels, other.queries]).toEqual([true, null, []]);
      expect(other.restricted).toBe(true);
      const file = await req(`/api/runs/${id}/export`, {
        json: { format: "csv", blockId: "s" },
        cookie: staff.cookie,
      });
      expect(file.status).toBe(403);
    });

    test("a hidden field fails its block and the rest runs", async () => {
      await protect("pay", "salary", { [hr]: "full" });
      const id = await run(staff);
      const r = (await body(req(`/api/runs/${id}`, { cookie: staff.cookie }))).run;
      expect(r.status).toBe("partial");
      const res = await body(req(`/api/runs/${id}/results`, { cookie: staff.cookie }));
      expect(res.results.filter((x: Any) => x.result).map((x: Any) => x.blockId)).toEqual(["d"]);
    });

    test("runs made before a protection, or before a change, are withheld", async () => {
      const before = await run(staff);
      const held = async (id: string) =>
        (await body(req(`/api/runs/${id}`, { cookie: staff.cookie }))).run.dataWithheld ?? false;
      expect(await held(before)).toBe(false);
      await protect("pay", "salary", { [everyone]: "masked" });
      expect(await held(before)).toBe(true);
      const masked = await run(staff);
      expect(await held(masked)).toBe(false);
      await protect("pay", "salary", null);
      expect(await held(masked)).toBe(true);
      expect(await held(before)).toBe(true);
    });

    test("masked runs export dots", async () => {
      await protect("pay", "salary", { [everyone]: "masked" });
      const id = await run(staff);
      const r = await req(`/api/runs/${id}/export`, {
        json: { format: "csv", blockId: "s" },
        cookie: staff2.cookie,
      });
      expect(await r.text()).toContain(`Dev,${MASK}`);
    });

    test("the access key covers columns, and equal access shares it", async () => {
      await protect("pay", "salary", { [hr]: "full" });
      expect(await key(boss)).toBe(await key(boss2));
      expect(await key(staff)).toBe(await key(staff2));
      expect(await key(boss)).not.toBe(await key(staff));
    });

    test("only models with a field on a protected column count as restricted", async () => {
      expect(await dataRestricted(app.sql, model)).toBe(false);
      await protect("people", "email", {});
      expect(await dataRestricted(app.sql, model)).toBe(true);
    });
  });
});

describe.skipIf(!hasDb)("column security in alerts and deliveries", () => {
  let x: DeliveryApp;
  let everyone: string;
  let source: string;
  const protect = (column: string, level: "full" | "masked" | null) =>
    x.app.req(`/api/sources/${source}/column-security`, {
      method: "PUT",
      json: {
        schema: "main",
        table: "sales",
        column,
        grants: level ? [{ groupId: everyone, level }] : [],
      },
      cookie: x.app.admin,
    });
  beforeAll(async () => {
    x = await startDeliveryApp();
    everyone = await everyoneId(x.app);
    source = (await readJson(await x.req("/api/sources", { cookie: x.app.admin }))).sources[0].id;
  }, 60_000);
  afterAll(() => x?.close());

  test("alerts on a masked measure aren't evaluated, and can't be saved", async () => {
    const editor = await x.user("editor");
    const report = await x.createReport(editor.cookie, {
      definition: deliveryDefinition(),
    });
    const s = await x.schedule(report, editor.cookie, {
      deliveries: [{ destinationId: x.hook, failureNotices: true }],
      alert: alert(),
    });
    expect((await protect("qty", "masked")).status).toBe(200);
    const id = await x.run(s.id);
    expect(await x.alertOf(id)).toMatchObject({ outcome: "not_evaluated", reason: "masked" });
    // On a restricted model the webhook gets nothing from an alert.
    expect((await x.rows(id)).every((r: Any) => r.status !== "delivered")).toBe(true);
    const again = await x.save(s, editor.cookie, { alert: alert({ values: [5] }) });
    expect(again.status).toBe(400);
    expect((await readJson(again)).error.message).toContain("in full");
    // Nor kept by leaving it out, which would evaluate it as this saver.
    expect((await x.save(s, editor.cookie)).status).toBe(400);
    const listed = await readJson(
      await x.req(`/api/reports/${report}/schedules`, { cookie: editor.cookie }),
    );
    expect(listed.restricted).toBe(true);
  });
});
