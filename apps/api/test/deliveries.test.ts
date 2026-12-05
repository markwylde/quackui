import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { deliveryAttempts } from "../src/metrics.ts";
import {
  type Any,
  alert,
  country,
  type DeliveryApp,
  day,
  definition,
  rendererUnavailable,
  startDeliveryApp,
  type U,
  until,
} from "./delivery-fixture.ts";
import { hasDb, readJson } from "./harness.ts";

const CONTENT = { pdf: true, xlsx: true, csv: ["t"] };

describe.skipIf(!hasDb)("scheduled deliveries", () => {
  let x: DeliveryApp;
  let editor: U;
  let editor2: U;
  let viewer: U;
  let report: string;

  beforeAll(async () => {
    x = await startDeliveryApp();
    editor = await x.user("editor");
    editor2 = await x.user("editor");
    viewer = await x.user("viewer");
    report = await x.createReport(editor.cookie);
  }, 60_000);
  afterAll(() => x?.close());
  beforeEach(() => x.quiet());

  const hook = (extra: object = {}) => ({ destinationId: x.hook, ...extra });
  const mail = (recipients: string[], extra: object = {}) => ({
    destinationId: x.mail,
    recipients,
    ...extra,
  });
  const chat = (extra: object = {}) => ({ destinationId: x.chat, channel: "#sales", ...extra });
  const make = (deliveries: object[], json: object = {}, cookie = editor.cookie, id = report) =>
    x.schedule(id, cookie, { deliveries, ...json });
  const uid = () => crypto.randomUUID().slice(0, 6);
  const rule = (v: string) => ({ conditions: [{ dimension: country, values: [v] }] });
  const history = async (runId: string, cookie = editor.cookie) =>
    (await readJson(await x.req(`/api/runs/${runId}/deliveries`, { cookie }))).deliveries as Any[];
  const setUser = (u: U, json: object) =>
    x.req(`/api/users/${u.id}`, { method: "PATCH", json, cookie: x.admin() });
  const shape = (rows: Any[]) => rows.map((d) => [d.target, d.status, d.mode ?? d.reason]);

  describe("saving", () => {
    const refusal = async (deliveries: object[], json: object = {}) => {
      try {
        await make(deliveries, json);
      } catch (err) {
        return err as Any;
      }
      throw new Error("accepted");
    };

    test("targets, files and domains must fit the destination", async () => {
      const strict = await x.destination({
        type: "email",
        name: `Strict ${uid()}`,
        config: x.emailConfig({ allowedDomains: ["corp.example"] }),
      });
      const domain = await refusal([
        { destinationId: strict, recipients: ["a@corp.example", "someone@other.example"] },
      ]);
      expect(domain.status).toBe(400);
      expect(domain.message).toContain("someone@other.example");
      expect(domain.message).not.toContain("a@corp.example");
      // A subdomain isn't the domain.
      expect(
        (await refusal([{ destinationId: strict, recipients: ["a@x.corp.example"] }])).status,
      ).toBe(400);
      for (const bad of [
        mail([]),
        mail(["not an address"]),
        mail(["a@x.io\r\nBcc: b@x.io"]),
        mail(["a@x.io"], { channel: "#a" }),
        chat({ channel: null }),
        chat({ channel: "#a b" }),
        chat({ recipients: ["a@x.io"] }),
        chat({ content: { data: ["t"] } }),
        hook({ channel: "#a" }),
        hook({ content: { pdf: true } }),
        hook({ content: { data: ["nope"] } }),
        mail(["a@x.io"], { content: { csv: ["nope"] } }),
        mail(["a@x.io"], { content: { csv: Array.from({ length: 11 }, () => "t") } }),
        mail(["a@x.io"], { note: "x".repeat(1001) }),
        { destinationId: crypto.randomUUID() },
      ])
        expect((await refusal([bad])).status).toBe(400);
      expect((await refusal(Array.from({ length: 11 }, () => hook()))).status).toBe(400);
      expect((await make(Array.from({ length: 10 }, () => hook()))).deliveries).toHaveLength(10);
    });

    test("a recipient whose domain is no longer allowed may stay, and gets nothing", async () => {
      const to = { type: "email", name: `Narrowed ${uid()}`, config: x.emailConfig() };
      const id = await x.destination(to);
      const s = await make([{ destinationId: id, recipients: ["a@old.example"] }]);
      const narrowed = await x.req(`/api/destinations/${id}`, {
        method: "PUT",
        json: { ...to, enabled: true, config: x.emailConfig({ allowedDomains: ["corp.example"] }) },
        cookie: x.admin(),
      });
      expect(narrowed.status).toBe(200);
      const keep = { id: s.deliveries[0].id, destinationId: id };
      const off = await x.save(s, editor.cookie, {
        deliveries: [{ ...keep, recipients: ["a@old.example"] }],
      });
      expect(off.status).toBe(200);
      const more = await x.save(s, editor.cookie, {
        deliveries: [{ ...keep, recipients: ["a@old.example", "b@old.example"] }],
      });
      expect(more.status).toBe(400);
      expect((await readJson(more)).error.message).not.toContain("a@old.example");
      const [row] = await x.attempt(await x.run(s.id));
      expect([row.status, row.reason]).toEqual(["cancelled", "domain_not_allowed"]);
    });

    test("recipients are lower-cased and repeated ones count once", async () => {
      const s = await make([mail(["Ann@X.io", "ann@x.io"])]);
      expect(s.deliveries[0].recipients).toEqual(["ann@x.io"]);
    });

    test("a disabled destination can't be added, but one already chosen stays", async () => {
      const name = `Off ${uid()}`;
      const id = await x.destination({ type: "slack", name, token: "t" });
      const s = await make([{ destinationId: id, channel: "#a" }]);
      await x.req(`/api/destinations/${id}`, {
        method: "PUT",
        json: { type: "slack", name, enabled: false },
        cookie: x.admin(),
      });
      expect((await refusal([{ destinationId: id, channel: "#a" }])).status).toBe(400);
      const { id: d } = s.deliveries[0];
      const kept = await x.save(s, editor.cookie, {
        deliveries: [{ id: d, destinationId: id, channel: "#a", note: "n" }],
      });
      expect(kept.status).toBe(200);
    });

    test("no public address: refused, naming the setting", async () => {
      const bare = await startDeliveryApp({ QUACKUI_PUBLIC_URL: "" });
      try {
        const ed = await bare.user("editor");
        const r = await bare.createReport(ed.cookie);
        const err = await bare
          .schedule(r, ed.cookie, { deliveries: [{ destinationId: bare.hook }] })
          .catch((e) => e);
        expect(err.status).toBe(400);
        expect(err.message).toContain("QUACKUI_PUBLIC_URL");
        expect((await bare.schedule(r, ed.cookie)).deliveries).toEqual([]);
      } finally {
        await bare.close();
      }
    }, 60_000);

    test("leaving deliveries out keeps them; an empty list removes them", async () => {
      const s = await make([hook({ note: "n" }), chat()]);
      const kept = (await readJson(await x.save(s, editor.cookie, { name: "Renamed" }))).schedule;
      expect(kept.deliveries).toEqual(s.deliveries);
      const gone = (await readJson(await x.save(s, editor.cookie, { deliveries: [] }))).schedule;
      expect(gone.deliveries).toEqual([]);
    });

    test("another schedule's delivery id isn't taken over", async () => {
      const a = await make([hook()]);
      const b = await make([chat()]);
      const r = await x.save(b, editor.cookie, {
        deliveries: [hook({ id: a.deliveries[0].id, note: "mine" })],
      });
      const [own] = await x.app.sql`SELECT schedule_id, note FROM schedule_deliveries
        WHERE id = ${a.deliveries[0].id}`;
      expect(own).toEqual({ schedule_id: a.id, note: "" });
      expect([200, 400]).toContain(r.status);
    });

    test("only those who can edit the schedule; viewers never see recipients or notes", async () => {
      const s = await make([mail(["secret-recipient@x.io"], { note: "secret-note" })]);
      expect((await x.save(s, viewer.cookie, { deliveries: [] })).status).toBe(403);
      const seen = await (
        await x.req(`/api/reports/${report}/schedules`, { cookie: viewer.cookie })
      ).text();
      expect(seen).toContain(s.id);
      expect(seen).not.toContain("secret-");
      const f = (
        await readJson(
          await x.req("/api/folders", { json: { name: `V ${uid()}` }, cookie: x.admin() }),
        )
      ).folder.id;
      const view = await x.group(`View ${uid()}`, [editor2]);
      const edit = await x.group(`Edit ${uid()}`, [editor]);
      await x.req(`/api/folders/${f}/grants`, {
        method: "PUT",
        json: {
          grants: [
            { groupId: view, level: "view" },
            { groupId: edit, level: "edit" },
          ],
        },
        cookie: x.admin(),
      });
      const id = await x.createReport(editor.cookie, { folderId: f });
      const t = await make([mail(["secret-recipient@x.io"])], {}, editor.cookie, id);
      expect((await x.save(t, editor2.cookie, { deliveries: [] })).status).toBe(403);
      const text = await (
        await x.req(`/api/reports/${id}/schedules`, { cookie: editor2.cookie })
      ).text();
      expect(text).not.toContain("secret-");
    });

    test("saving deliveries makes the saver the owner", async () => {
      const s = await make([hook()]);
      expect(s.owner.id).toBe(editor.id);
      const saved = (
        await readJson(await x.save(s, editor2.cookie, { deliveries: [hook(), chat()] }))
      ).schedule;
      expect(saved.owner.id).toBe(editor2.id);
      const id = await x.run(s.id);
      const [run] = await x.app.sql`SELECT run_as FROM report_runs WHERE id = ${id}`;
      expect(run.run_as).toBe(editor2.id);
    });
  });

  describe("what each run sends", () => {
    test("succeeded: each recipient gets a link and the files", async () => {
      const s = await make([mail(["a@out.io", "b@out.io"], { content: CONTENT, note: "Hello" })]);
      const id = await x.run(s.id);
      expect(x.smtp.mails).toEqual([]); // queued apart from the run
      expect(shape(await x.attempt(id))).toEqual([
        ["a@out.io", "delivered", "data"],
        ["b@out.io", "delivered", "data"],
      ]);
      for (const to of ["a@out.io", "b@out.io"]) {
        const m = x.mailTo(to);
        expect(m?.attachments).toHaveLength(3);
        expect(m?.attachments.map((a) => a.split(".").pop()).sort()).toEqual([
          "csv",
          "pdf",
          "xlsx",
        ]);
        expect(m?.text).toContain(`https://bi.example.com/runs/${id}`);
        expect(m?.text).toContain("Hello");
        expect(m?.headers.filter((h) => /^to:/i.test(h))).toEqual([`To: ${to}`]);
      }
    });

    test("a webhook carries the chosen blocks' rows", async () => {
      const s = await make([hook({ content: { data: ["t"] } })]);
      const id = await x.run(s.id);
      await x.attempt(id);
      const [b] = x.hookBodies();
      expect(b).toMatchObject({
        version: 1,
        event: "report.delivery",
        status: "succeeded",
        run: { id },
        schedule: { id: s.id, name: s.name },
        omitted: [],
      });
      expect(b.blocks).toHaveLength(1);
      expect(b.blocks[0]).toMatchObject({ id: "t", title: "Returns", incomplete: false });
      expect(b.blocks[0].rows.map((r: Any) => r[0]).sort()).toEqual(["FR", "UK"]);
    });

    test("partial: says it's incomplete, which block is missing, and the files mark it", async () => {
      const s = await make([
        mail(["a@out.io"], { content: { csv: ["u"], xlsx: true } }),
        hook({ content: { data: ["t", "u"] } }),
      ]);
      x.failQuery();
      const id = await x.run(s.id);
      const rows = await x.attempt(id);
      expect(rows.map((d) => [d.trigger, d.status])).toEqual([
        ["schedule", "delivered"],
        ["schedule", "delivered"],
      ]);
      const m = x.mailTo("a@out.io");
      expect(m?.text).toContain("Returns");
      expect(m?.text).toContain("incomplete");
      const [b] = x.hookBodies();
      expect(b.status).toBe("partial");
      expect(b.blocks.map((k: Any) => k.id)).toEqual(["u"]);
      expect(b.omitted[0]).toContain("Returns");
      expect(JSON.stringify(b)).not.toContain("secret_table");
    });

    test("failed: only opted-in deliveries hear, with a link and no data or error", async () => {
      const def = definition();
      const id = await x.createReport(editor.cookie, {
        definition: { ...def, blocks: [def.blocks[0]] },
      });
      const s = await make(
        [
          mail(["a@out.io"], { content: CONTENT, failureNotices: true }),
          hook({ content: { data: ["t"] }, failureNotices: true }),
          chat({ content: CONTENT }),
        ],
        {},
        editor.cookie,
        id,
      );
      x.failQuery();
      const runId = await x.run(s.id);
      const rows = await x.attempt(runId);
      expect(rows.map((d) => [d.destination_type, d.trigger, d.status, d.mode])).toEqual([
        ["email", "failure", "delivered", "link_only"],
        ["webhook", "failure", "delivered", "link_only"],
      ]);
      const m = x.mailTo("a@out.io");
      expect(m?.attachments).toEqual([]);
      expect(m?.text).not.toContain("secret_table");
      const [b] = x.hookBodies();
      expect(b.event).toBe("run.failed");
      for (const k of ["status", "alert", "blocks"]) expect(b).not.toHaveProperty(k);
      expect(JSON.stringify(b)).not.toContain("secret_table");
    });

    test("cancelled, skipped and manual runs send nothing", async () => {
      const s = await make([hook({ failureNotices: true })]);
      const queued = await x.fire(s.id);
      const skipped = await x.fire(s.id);
      await x.req(`/api/runs/${queued}/cancel`, { method: "POST", cookie: editor.cookie });
      const manual = await x.manual(report, editor.cookie);
      for (const id of [queued, skipped, manual]) expect(await x.rows(id)).toEqual([]);
    });

    test("a restart-interrupted run sends its failure notice", async () => {
      const s = await make([hook({ failureNotices: true }), chat()]);
      const id = await x.fire(s.id);
      await x.app
        .sql`UPDATE report_runs SET status = 'running', started_at = now() - interval '1 day'
        WHERE id = ${id}`;
      await x.app.runs.reconcile(true);
      const [run] = await x.app.sql`SELECT status FROM report_runs WHERE id = ${id}`;
      expect(run.status).toBe("failed");
      const rows = await x.attempt(id);
      expect(rows.map((d) => [d.destination_type, d.trigger, d.status])).toEqual([
        ["webhook", "failure", "delivered"],
      ]);
    });

    test("so does a run left running with nothing executing it, once; a cancelled one doesn't", async () => {
      const stuck = async () => {
        const s = await make([hook({ failureNotices: true }), chat()]);
        const id = await x.fire(s.id);
        await x.app
          .sql`UPDATE report_runs SET status = 'running', started_at = now() - interval '1 hour'
          WHERE id = ${id}`;
        return id;
      };
      const failed = await stuck();
      const cancelled = await stuck();
      await x.app.sql`UPDATE report_runs SET cancel_requested_at = now() WHERE id = ${cancelled}`;
      await Promise.all([x.app.runs.reconcile(), x.app.runs.reconcile()]);
      for (const [id, want] of [
        [failed, "failed"],
        [cancelled, "cancelled"],
      ]) {
        const [run] = await x.app.sql`SELECT status FROM report_runs WHERE id = ${id}`;
        expect(run.status).toBe(want);
      }
      expect((await x.rows(cancelled)).length).toBe(0);
      expect((await x.attempt(failed)).map((d) => [d.trigger, d.status])).toEqual([
        ["failure", "delivered"],
      ]);
    });

    test("so does a queued run whose job was lost", async () => {
      const s = await make([hook({ failureNotices: true })]);
      const id = await x.fire(s.id);
      await x.app
        .sql`UPDATE report_runs SET queued_at = now() - interval '5 minutes' WHERE id = ${id}`;
      await x.app.runs.reconcile();
      expect((await x.attempt(id)).map((d) => [d.trigger, d.status])).toEqual([
        ["failure", "delivered"],
      ]);
    });

    test("a queue that is down leaves the run as it ended and the delivery waiting", async () => {
      const s = await make([hook()]);
      const boss = x.app.runs.boss as Any;
      const id = await x.fire(s.id);
      x.app.runs.boss = {
        ...boss,
        send: async (queue: string, ...rest: Any[]) => {
          if (queue === "reports.deliver") throw new Error("queue down");
          return boss.send(queue, ...rest);
        },
      } as Any;
      try {
        await x.app.runs.execute(id).catch(() => {});
      } finally {
        x.app.runs.boss = boss;
      }
      const [run] = await x.app.sql`SELECT status FROM report_runs WHERE id = ${id}`;
      expect(run.status).toBe("succeeded");
      expect((await x.rows(id)).map((d) => [d.status, d.job_id])).toEqual([["pending", null]]);
      await x.app.sql`UPDATE deliveries SET created_at = now() - interval '1 minute'
        WHERE run_id = ${id}`;
      await x.app.deliveries.reconcile();
      expect((await x.rows(id))[0].job_id).toBeTruthy();
      expect((await x.attempt(id))[0].status).toBe("delivered");
    });

    test("deliveries edited or removed since the run was queued are recorded, never sent", async () => {
      const s = await make([hook(), chat()]);
      const id = await x.fire(s.id);
      const [h, c] = s.deliveries;
      await x.save(s, editor.cookie, { deliveries: [hook({ id: h.id, note: "changed" })] });
      expect(c.id).toBeTruthy();
      await x.app.runs.execute(id);
      const rows = await x.attempt(id);
      expect(rows.map((d) => [d.status, d.reason])).toEqual([
        ["cancelled", "delivery_changed"],
        ["cancelled", "delivery_removed"],
      ]);
      expect(x.net.received).toEqual([]);
    });
  });

  describe("owner", () => {
    const changes: [string, (u: U) => Promise<unknown>][] = [
      ["disabled", (u) => setUser(u, { disabled: true })],
      ["demoted", (u) => setUser(u, { role: "viewer" })],
      [
        "deleted",
        (u) => x.app.sql`UPDATE report_schedules SET owner_id = NULL WHERE owner_id = ${u.id}`,
      ],
    ];
    for (const [what, change] of changes) {
      test(`${what} when the turn fires: a failed run, no data and a notice`, async () => {
        const owner = await x.user("editor");
        const s = await make(
          [hook({ content: { data: ["t"] }, failureNotices: true }), chat()],
          {},
          owner.cookie,
        );
        await change(owner);
        const id = await x.fire(s.id);
        const [run] = await x.app.sql`SELECT status, error_code FROM report_runs WHERE id = ${id}`;
        expect(run).toEqual({ status: "failed", error_code: "owner_unavailable" });
        const rows = await x.attempt(id);
        expect(rows.map((d) => [d.destination_type, d.trigger, d.status, d.mode])).toEqual([
          ["webhook", "failure", "delivered", "link_only"],
        ]);
        expect(x.hookBodies()[0]).not.toHaveProperty("blocks");
      });

      if (what !== "deleted")
        test(`${what} between firing and execution: the same`, async () => {
          const owner = await x.user("editor");
          const s = await make(
            [hook({ content: { data: ["t"] }, failureNotices: true })],
            {},
            owner.cookie,
          );
          const id = await x.fire(s.id);
          await change(owner);
          await x.app.runs.execute(id);
          const [run] = await x.app
            .sql`SELECT status, error_code FROM report_runs WHERE id = ${id}`;
          expect(run).toEqual({ status: "failed", error_code: "owner_unavailable" });
          expect((await x.attempt(id)).map((d) => [d.trigger, d.status])).toEqual([
            ["failure", "delivered"],
          ]);
        });
    }
  });

  describe("every attempt is checked again", () => {
    /** Queues a delivery, fails its first attempt, changes something, then tries again. */
    const afterFirstFailure = async (
      owner: U,
      d: object,
      change: (s: Any, runId: string) => Promise<unknown>,
      json: object = {},
    ) => {
      const s = await make([d], json, owner.cookie);
      const id = await x.run(s.id);
      x.net.handle(() => new Response("", { status: 503 }));
      x.smtp.script(() => "451 later");
      const [first] = await x.attempt(id);
      expect(first).toMatchObject({ status: "pending", tries: 1 });
      await change(s, id);
      x.quiet();
      const [second] = await x.attempt(id);
      return second as Any;
    };
    const nothingSent = () => {
      expect(x.net.received).toEqual([]);
      expect(x.smtp.mails).toEqual([]);
    };

    const contents: [string, () => object, object][] = [
      ["files", () => mail(["a@out.io"], { content: CONTENT }), {}],
      ["inline rows", () => hook({ content: { data: ["t"] } }), {}],
      ["alert values", () => hook(), { alert: { ...alert({ values: [1], mode: "every_time" }) } }],
    ];
    for (const [what, d, json] of contents) {
      test(`${what}: a disabled, demoted or excluded owner cancels the retry`, async () => {
        for (const change of [
          (u: U) => setUser(u, { disabled: true }),
          (u: U) => setUser(u, { role: "viewer" }),
        ]) {
          const owner = await x.user("editor");
          const row = await afterFirstFailure(owner, d(), () => change(owner), json);
          expect([row.status, row.reason]).toEqual(["cancelled", "owner_not_allowed"]);
          nothingSent();
        }
      });

      test(`${what}: an edited delivery, removed delivery or deleted schedule cancels it`, async () => {
        const edited = await afterFirstFailure(
          editor,
          d(),
          (s) => {
            const { id, destination, ...rest } = s.deliveries[0];
            return x.save(s, editor.cookie, {
              deliveries: [{ ...rest, id, destinationId: destination.id, note: "x" }],
            });
          },
          json,
        );
        expect([edited.status, edited.reason]).toEqual(["cancelled", "delivery_changed"]);
        const removed = await afterFirstFailure(
          editor,
          d(),
          (s) => x.save(s, editor.cookie, { deliveries: [], alert: null }),
          json,
        );
        expect([removed.status, removed.reason]).toEqual(["cancelled", "delivery_removed"]);
        const deleted = await afterFirstFailure(
          editor,
          d(),
          (s) => x.req(`/api/schedules/${s.id}`, { method: "DELETE", cookie: editor.cookie }),
          json,
        );
        expect(deleted.status).toBe("cancelled");
        nothingSent();
      });

      test(`${what}: a disabled or edited destination cancels it`, async () => {
        const own = async () => {
          const base = d() as Any;
          const id = base.recipients
            ? await x.destination({ type: "email", name: `M ${uid()}`, config: x.emailConfig() })
            : await x.destination({
                type: "webhook",
                name: `H ${uid()}`,
                address: "https://hooks.test/own",
                signingSecret: "another-signing-secret",
              });
          return { ...base, destinationId: id };
        };
        const put = async (id: string, json: object) => {
          const { destinations } = await readJson(
            await x.req("/api/destinations", { cookie: x.admin() }),
          );
          const cur = destinations.find((q: Any) => q.id === id);
          const r = await x.req(`/api/destinations/${id}`, {
            method: "PUT",
            json: {
              type: cur.type,
              name: cur.name,
              ...(cur.email ? { config: cur.email } : {}),
              ...json,
            },
            cookie: x.admin(),
          });
          expect(r.status).toBe(200);
        };
        const off = (await own()) as Any;
        const a = await afterFirstFailure(
          editor,
          off,
          () => put(off.destinationId, { enabled: false }),
          json,
        );
        expect(a.status).toBe("cancelled");
        const moved = (await own()) as Any;
        const b = await afterFirstFailure(
          editor,
          moved,
          () =>
            put(
              moved.destinationId,
              moved.recipients
                ? { config: x.emailConfig({ fromName: "Other" }) }
                : { address: "https://hooks.test/other", signingSecret: "another-signing-secret" },
            ),
          json,
        );
        expect(b.status).toBe("cancelled");
        nothingSent();
      });
    }

    test("a removed recipient gets nothing more", async () => {
      const row = await afterFirstFailure(editor, mail(["a@out.io", "b@out.io"]), (s) =>
        x.save(s, editor.cookie, {
          deliveries: [mail(["b@out.io"], { id: s.deliveries[0].id })],
        }),
      );
      expect(row.status).toBe("cancelled");
      nothingSent();
    });

    test("an owner without the report's folder cancels it", async () => {
      const owner = await x.user("editor");
      const f = (
        await readJson(
          await x.req("/api/folders", { json: { name: `F ${uid()}` }, cookie: x.admin() }),
        )
      ).folder.id;
      const g = await x.group(`G ${uid()}`, [owner]);
      const grant = (grants: object[]) =>
        x.req(`/api/folders/${f}/grants`, { method: "PUT", json: { grants }, cookie: x.admin() });
      await grant([{ groupId: g, level: "edit" }]);
      const id = await x.createReport(owner.cookie, { folderId: f });
      const s = await make([hook({ content: { data: ["t"] } })], {}, owner.cookie, id);
      const runId = await x.run(s.id);
      await grant([]);
      const [row] = await x.attempt(runId);
      expect([row.status, row.reason]).toEqual(["cancelled", "owner_not_allowed"]);
      nothingSent();
    });

    test("a change while a file is being made is caught before sending", async () => {
      const owner = await x.user("editor");
      const s = await make([mail(["a@out.io"], { content: { pdf: true } })], {}, owner.cookie);
      const id = await x.run(s.id);
      x.control.pdf = async () => {
        await setUser(owner, { disabled: true });
        return new TextEncoder().encode("%PDF-fake");
      };
      const [row] = await x.attempt(id);
      expect([row.status, row.reason]).toEqual(["cancelled", "owner_not_allowed"]);
      nothingSent();
    });

    test("a job that isn't the row's own does nothing", async () => {
      const s = await make([hook()]);
      const id = await x.run(s.id);
      const [d] = await x.rows(id);
      await x.app.deliveries.process(d.id, crypto.randomUUID());
      nothingSent();
      await x.attempt(id);
      await x.app.deliveries.process(d.id, d.job_id);
      expect(x.hooks()).toHaveLength(1);
    });
  });

  describe("who gets data", () => {
    let m: string;
    let secured: string;
    let uk: U;
    let fr: U;
    let ukEditor: U;
    let ukGroup: string;

    beforeAll(async () => {
      uk = await x.user("viewer");
      fr = await x.user("viewer");
      ukEditor = await x.user("editor");
      m = await x.createModel(`Secured ${uid()}`);
      ukGroup = await x.group(`UK ${uid()}`, [uk, ukEditor]);
      const frGroup = await x.group(`FR ${uid()}`, [fr]);
      await x.secure(m, { [ukGroup]: rule("UK"), [frGroup]: rule("FR") });
      secured = await x.createReport(ukEditor.cookie, { modelId: m });
    });

    const secureRun = async (deliveries: object[], json: object = {}) => {
      const s = await make(deliveries, json, ukEditor.cookie, secured);
      return x.run(s.id);
    };

    test("unconditional: only the matching user gets files, and the history says why", async () => {
      const id = await secureRun([
        mail([uk.email, fr.email, "out@out.io"], { content: { csv: ["t"] } }),
        chat({ content: { csv: ["t"] } }),
        hook({ content: { data: ["t"] } }),
      ]);
      const rows = await x.attempt(id);
      expect(rows.map((d) => [d.target, d.status, d.mode, d.mode_reason])).toEqual([
        [uk.email, "delivered", "data", null],
        [fr.email, "delivered", "link_only", "recipient_not_eligible"],
        ["out@out.io", "delivered", "link_only", "recipient_not_eligible"],
        ["#sales", "delivered", "link_only", "recipient_not_eligible"],
        [null, "delivered", "link_only", "recipient_not_eligible"],
      ]);
      expect(x.mailTo(uk.email)?.attachments).toHaveLength(1);
      expect(x.mailTo(uk.email)?.text).toContain("UK");
      for (const to of [fr.email, "out@out.io"]) {
        expect(x.mailTo(to)?.attachments).toEqual([]);
        expect(x.mailTo(to)?.text).toContain(`/runs/${id}`);
      }
      const slack = x.net.received.filter((r) => r.host === "slack.com").map((r) => r.path);
      expect(slack).toEqual(["/api/chat.postMessage"]);
      const [b] = x.hookBodies();
      for (const k of ["status", "alert", "blocks"]) expect(b).not.toHaveProperty(k);
      const listed = await history(id, ukEditor.cookie);
      expect(listed.at(-1).modeReason.message).toContain("Row security");
    });

    test("an alert reaches only eligible users: the webhook gets no request", async () => {
      const id = await secureRun([mail([uk.email, fr.email, "out@out.io"]), hook(), chat()], {
        alert: alert({ values: [1] }),
      });
      const rows = await x.attempt(id);
      expect(rows.map((d) => [d.target, d.status, d.reason])).toEqual([
        [uk.email, "delivered", null],
        [fr.email, "cancelled", "recipient_not_eligible"],
        ["out@out.io", "cancelled", "recipient_not_eligible"],
        [null, "cancelled", "recipient_not_eligible"],
        ["#sales", "cancelled", "recipient_not_eligible"],
      ]);
      expect(x.net.received).toEqual([]);
      expect(x.smtp.mails.map((q) => q.to[0])).toEqual([uk.email]);
    });

    test("so does a notice that the alert couldn't be evaluated", async () => {
      const s = await make(
        [mail([uk.email, fr.email], { failureNotices: true }), hook({ failureNotices: true })],
        { alert: alert({ values: [1] }) },
        ukEditor.cookie,
        secured,
      );
      x.failQuery();
      const id = await x.run(s.id);
      const rows = await x.attempt(id);
      expect(rows.map((d) => [d.target, d.trigger, d.status, d.mode])).toEqual([
        [uk.email, "alert_notice", "delivered", "link_only"],
        [fr.email, "alert_notice", "cancelled", null],
        [null, "alert_notice", "cancelled", null],
      ]);
      expect(x.net.received).toEqual([]);
    });

    test("rules changed between the run and the attempt: no data", async () => {
      const guest = await x.user("viewer");
      const add = (method: "POST" | "DELETE") =>
        x.req(
          method === "POST"
            ? `/api/groups/${ukGroup}/members`
            : `/api/groups/${ukGroup}/members/${guest.id}`,
          {
            method,
            ...(method === "POST" ? { json: { userId: guest.id } } : {}),
            cookie: x.admin(),
          },
        );
      await add("POST");
      const id = await secureRun([mail([guest.email], { content: { csv: ["t"] } })]);
      x.smtp.script(() => "451 later");
      await x.attempt(id);
      x.smtp.script(undefined);
      expect((await add("DELETE")).ok).toBe(true);
      const [row] = await x.attempt(id);
      expect([row.status, row.mode]).toEqual(["delivered", "link_only"]);
      expect(x.mailTo(guest.email)?.attachments).toEqual([]);
    });

    test("the schedule list and run detail say the model is secured", async () => {
      const told = async (reportId: string, cookie: string) => {
        const { restricted } = await readJson(
          await x.req(`/api/reports/${reportId}/schedules`, { cookie }),
        );
        const s = await make([hook()], {}, cookie, reportId);
        const runId = await x.run(s.id);
        const { run } = await readJson(await x.req(`/api/runs/${runId}`, { cookie }));
        return [restricted, run.restricted];
      };
      expect(await told(secured, ukEditor.cookie)).toEqual([true, true]);
      expect(await told(report, editor.cookie)).toEqual([false, false]);
    });

    test("enabled with no rules: an admin's run carries no data to an outside address", async () => {
      const bare = await x.createModel(`Bare ${uid()}`);
      await x.secure(bare, {});
      const id = await x.createReport(x.admin(), { modelId: bare });
      const s = await make(
        [mail(["out@out.io"], { content: { csv: ["t"] } }), hook({ content: { data: ["t"] } })],
        {},
        x.admin(),
        id,
      );
      const runId = await x.run(s.id);
      expect((await x.attempt(runId)).map((d) => [d.status, d.mode])).toEqual([
        ["delivered", "link_only"],
        ["delivered", "link_only"],
      ]);
      expect(x.mailTo("out@out.io")?.attachments).toEqual([]);
    });

    test("security switched on after the run: no data", async () => {
      const late = await x.createModel(`Late ${uid()}`);
      const id = await x.createReport(editor.cookie, { modelId: late });
      const s = await make([hook({ content: { data: ["t"] } })], {}, editor.cookie, id);
      const runId = await x.run(s.id);
      await x.secure(late, {});
      const [row] = await x.attempt(runId);
      // The owner's own rows are gone too, so the send stops altogether.
      expect(row.mode).not.toBe("data");
      for (const b of x.hookBodies()) expect(b).not.toHaveProperty("blocks");
    });

    test("an account that can't read the report, or is disabled, gets a link only", async () => {
      const f = (
        await readJson(
          await x.req("/api/folders", { json: { name: `A ${uid()}` }, cookie: x.admin() }),
        )
      ).folder.id;
      const g = await x.group(`AG ${uid()}`, [editor, uk]);
      await x.req(`/api/folders/${f}/grants`, {
        method: "PUT",
        json: { grants: [{ groupId: g, level: "edit" }] },
        cookie: x.admin(),
      });
      const off = await x.user("viewer");
      await setUser(off, { disabled: true });
      const id = await x.createReport(editor.cookie, { folderId: f });
      const s = await make(
        [mail([uk.email, fr.email, off.email, "out@out.io"], { content: { csv: ["t"] } })],
        {},
        editor.cookie,
        id,
      );
      const runId = await x.run(s.id);
      expect((await x.attempt(runId)).map((d) => [d.target, d.mode, d.mode_reason])).toEqual([
        [uk.email, "data", null],
        [fr.email, "link_only", "recipient_not_allowed"],
        [off.email, "link_only", "recipient_not_allowed"],
        ["out@out.io", "data", null],
      ]);
      expect(x.mailTo(fr.email)?.attachments).toEqual([]);
      expect(x.mailTo(off.email)?.attachments).toEqual([]);
      expect(x.mailTo("out@out.io")?.attachments).toHaveLength(1);
    });
  });

  describe("SSO addresses", () => {
    test("a linked account's address must be the one its provider last verified", async () => {
      const u = await x.user("viewer");
      const m = await x.createModel(`Sso ${uid()}`);
      const ed = await x.user("editor");
      const g = await x.group(`Sso ${uid()}`, [u, ed]);
      await x.secure(m, { [g]: rule("UK") });
      const id = await x.createReport(ed.cookie, { modelId: m });
      const s = await make([mail([u.email], { content: { csv: ["t"] } })], {}, ed.cookie, id);
      const issuer = "https://idp.example";
      const config = x.app.deliveries.config as Any;
      const before = config.oidc;
      config.oidc = { ...(before ?? {}), issuer };
      try {
        const mode = async (verified: string | null) => {
          await x.app.sql`DELETE FROM user_identities WHERE user_id = ${u.id}`;
          await x.app.sql`INSERT INTO user_identities (user_id, issuer, subject, verified_email)
            VALUES (${u.id}, ${issuer}, ${uid()}, ${verified})`;
          const [row] = await x.attempt(await x.run(s.id));
          return row.mode;
        };
        expect(await mode(u.email.toUpperCase())).toBe("data");
        expect(await mode("old@x.io")).toBe("link_only");
        expect(await mode(null)).toBe("link_only");
        // Single sign-on switched off or moved: the last verified address still counts.
        for (const now of [before, { ...(before ?? {}), issuer: "https://new.example" }]) {
          config.oidc = now;
          expect(await mode("old@x.io")).toBe("link_only");
          expect(await mode(u.email)).toBe("data");
        }
        // Not linked: the account's own address is enough.
        await x.app.sql`DELETE FROM user_identities WHERE user_id = ${u.id}`;
        expect((await x.attempt(await x.run(s.id)))[0].mode).toBe("data");
      } finally {
        config.oidc = before;
      }
    });
  });

  describe("link-only content", () => {
    test("no values, answers, periods, conditions or errors by any route", async () => {
      const m = await x.createModel(`Link ${uid()}`);
      const ed = await x.user("editor");
      const g = await x.group(`Link ${uid()}`, [ed]);
      await x.secure(m, { [g]: rule("UK") });
      const id = await x.createReport(ed.cookie, {
        modelId: m,
        definition: definition({
          filters: [
            {
              id: "p1",
              field: country,
              op: "in",
              values: [],
              prompt: { label: "Where", required: false },
            },
            { id: "f2", field: day, op: "in_period", values: ["previous:month"] },
          ],
        }),
      });
      const s = await make(
        [
          mail(["out@out.io"], { content: CONTENT, note: "A note" }),
          chat({ content: CONTENT, note: "A note" }),
          hook({ content: { data: ["t"] }, note: "A note" }),
        ],
        { answers: { p1: ["UK"] } },
        ed.cookie,
        id,
      );
      x.failQuery("secret failure text");
      const runId = await x.run(s.id);
      await x.attempt(runId);
      const post = x.net.received.find((r) => r.path === "/api/chat.postMessage")?.body ?? "";
      const body = x.hooks()[0]?.body ?? "";
      const text = x.mailTo("out@out.io")?.text ?? "";
      const now = new Date();
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
        .toISOString()
        .slice(0, 7);
      for (const t of [post, body, text]) {
        expect(t).toContain(`/runs/${runId}`);
        expect(t).toContain("A note");
        for (const secret of [
          "UK",
          "Where",
          "Returns",
          "Second",
          "secret failure",
          "previous:month",
          "SELECT",
        ])
          expect(t).not.toContain(secret);
        expect(t).not.toContain(`${month}-`);
      }
    });

    test("a message with data states the period's dates and zone; a link-only one doesn't", async () => {
      const u = await x.user("viewer");
      const id = await x.createReport(editor.cookie, {
        definition: definition({
          filters: [{ id: "f1", field: day, op: "in_period", values: ["previous:month"] }],
        }),
      });
      const zone = { timezone: "Asia/Tokyo" };
      const s = await make([mail(["out@out.io"]), hook()], zone, editor.cookie, id);
      const runId = await x.run(s.id);
      await setUser(u, { disabled: true });
      await x.attempt(runId);
      const [run] = await x.app.sql`SELECT resolved_periods FROM report_runs WHERE id = ${runId}`;
      const p = (
        typeof run.resolved_periods === "string"
          ? JSON.parse(run.resolved_periods)
          : run.resolved_periods
      )[0];
      const text = x.mailTo("out@out.io")?.text ?? "";
      for (const part of [p.start, p.end, p.timeZone]) expect(text).toContain(part);
      expect(x.hookBodies()[0].periods[0]).toMatchObject({ start: p.start, end: p.end });
      // The same run to an account that may not read it.
      const t = await make([mail([u.email])], zone, editor.cookie, id);
      const second = await x.run(t.id);
      await x.attempt(second);
      const bare = x.mailTo(u.email)?.text ?? "x";
      for (const part of [p.start, p.end, p.timeZone, "previous:month"])
        expect(bare).not.toContain(part);
    });

    test("a forwarded link asks for sign-in, then applies the viewer's own access", async () => {
      const m = await x.createModel(`Fwd ${uid()}`);
      const ed = await x.user("editor");
      const g = await x.group(`Fwd ${uid()}`, [ed]);
      await x.secure(m, { [g]: rule("UK") });
      const id = await x.createReport(ed.cookie, { modelId: m });
      const s = await make([mail(["out@out.io"])], {}, ed.cookie, id);
      const runId = await x.run(s.id);
      expect((await x.req(`/api/runs/${runId}`)).status).toBe(401);
      const other = (await readJson(await x.req(`/api/runs/${runId}`, { cookie: viewer.cookie })))
        .run;
      expect(other.dataWithheld).toBe(true);
    });
  });

  describe("files and limits", () => {
    const wait = () => {
      x.app.deliveries.retryDelays = [0, 0, 0, 0];
    };

    test("too large: sent with the link and a note, and history says so", async () => {
      const config = x.app.deliveries.config.deliveries;
      const max = config.maxAttachmentBytes;
      config.maxAttachmentBytes = 50;
      try {
        const s = await make([mail(["a@out.io"], { content: { xlsx: true, csv: ["t"] } })]);
        const id = await x.run(s.id);
        const [row] = await x.attempt(id);
        expect(row.status).toBe("delivered");
        const m = x.mailTo("a@out.io");
        expect(m?.attachments.some((a) => a.endsWith(".xlsx"))).toBe(false);
        expect(m?.text).toContain("The Excel file was left out");
        expect(m?.text).toContain(`/runs/${id}`);
        expect((await history(id))[0].omitted[0]).toContain("The Excel file was left out");
      } finally {
        config.maxAttachmentBytes = max;
      }
    });

    test("the mail server says too large: sent again without files", async () => {
      const s = await make([mail(["a@out.io"], { content: { csv: ["t"] } })]);
      const id = await x.run(s.id);
      let n = 0;
      x.smtp.script((c) => (c === "END" && n++ === 0 ? "552 too big" : null));
      const [row] = await x.attempt(id);
      expect(row.status).toBe("delivered");
      const m = x.mailTo("a@out.io");
      expect(m?.attachments).toEqual([]);
      expect(m?.text).toContain("was left out");
    });

    test("a CSV of a block that failed is left out; the rest sends", async () => {
      const s = await make([mail(["a@out.io"], { content: { csv: ["t", "u"] } })]);
      x.failQuery();
      const id = await x.run(s.id);
      await x.attempt(id);
      const m = x.mailTo("a@out.io");
      expect(m?.text).toContain("Returns");
      expect(m?.attachments.length).toBeGreaterThan(0);
    });

    test("renderer down: retried, and on the last attempt only the PDF is left out", async () => {
      const s = await make([mail(["a@out.io"], { content: { pdf: true, csv: ["t"] } })]);
      const id = await x.run(s.id);
      x.control.pdf = rendererUnavailable;
      const delays = x.app.deliveries.retryDelays;
      wait();
      try {
        for (let i = 1; i <= 4; i++) {
          const [row] = await x.attempt(id);
          expect([row.status, row.tries]).toEqual(["pending", i]);
        }
        expect(x.smtp.mails).toEqual([]);
        const [row] = await x.attempt(id);
        expect(row.status).toBe("delivered");
        const m = x.mailTo("a@out.io");
        expect(m?.attachments).toHaveLength(1);
        expect(m?.text).toContain("The PDF was left out");
        const [run] = await x.app.sql`SELECT status FROM report_runs WHERE id = ${id}`;
        expect(run.status).toBe("succeeded");
      } finally {
        x.app.deliveries.retryDelays = delays;
      }
    });

    test("report and schedule names can't add headers, recipients or mentions", async () => {
      const id = await x.createReport(editor.cookie, { name: `Inj ${uid()}` });
      await x.app
        .sql`UPDATE reports SET name = ${"Sales\r\nBcc: evil@x.io <!channel>"} WHERE id = ${id}`;
      const s = await make([mail(["a@out.io"]), chat()], {}, editor.cookie, id);
      const runId = await x.run(s.id);
      expect((await x.attempt(runId)).map((d) => d.status)).toEqual(["delivered", "delivered"]);
      expect(x.smtp.mails.flatMap((q) => q.to)).toEqual(["a@out.io"]);
      expect(x.mailTo("a@out.io")?.headers.some((h) => /^bcc:/i.test(h))).toBe(false);
      expect(JSON.parse(x.net.received.at(-1)?.body ?? "{}").text).not.toContain("<!channel>");
    });

    test("Slack: bot not in the channel fails at once and says to invite it", async () => {
      const s = await make([chat()]);
      const id = await x.run(s.id);
      x.net.handle(() => Response.json({ ok: false, error: "not_in_channel" }));
      const [row] = await x.attempt(id);
      expect([row.status, row.tries]).toEqual(["failed", 1]);
      const [d] = await history(id);
      expect(d.reason.message.toLowerCase()).toContain("invite");
    });
  });

  describe("retries", () => {
    test("a temporary outage: the third attempt delivers, and all three are recorded", async () => {
      const s = await make([mail(["a@out.io"])]);
      const id = await x.run(s.id);
      const retried = { type: "email", outcome: "retry" };
      const delivered = { type: "email", outcome: "delivered" };
      const before = [deliveryAttempts.get(retried), deliveryAttempts.get(delivered)];
      x.smtp.script((c) => (c.startsWith("EHLO") ? "421 down host-7.internal" : null));
      await x.attempt(id);
      await x.attempt(id);
      x.smtp.script(undefined);
      const [row] = await x.attempt(id);
      expect([row.status, row.tries]).toEqual(["delivered", 3]);
      expect([deliveryAttempts.get(retried), deliveryAttempts.get(delivered)]).toEqual([
        (before[0] ?? 0) + 2,
        (before[1] ?? 0) + 1,
      ]);
      const [d] = await history(id);
      expect(d.attempts.map((a: Any) => a.outcome)).toEqual(["retry", "retry", "delivered"]);
      expect(JSON.stringify(d)).not.toContain("host-7");
      const [run] = await x.app.sql`SELECT status FROM report_runs WHERE id = ${id}`;
      expect(run.status).toBe("succeeded");
    });

    test("delays grow, honour Retry-After, and stop at the limit", async () => {
      const s = await make([hook()]);
      const id = await x.run(s.id);
      x.net.handle(() => new Response("", { status: 500 }));
      const waits: number[] = [];
      for (let i = 0; i < 5; i++) {
        await x.attempt(id);
        const job = x.control.sent.filter((j) => j.queue === "reports.deliver").at(-1);
        waits.push(job?.options.startAfter ?? 0);
      }
      expect(waits.slice(0, 4)).toEqual([60, 300, 1800, 7200]);
      const [row] = await x.rows(id);
      expect([row.status, row.tries]).toEqual(["failed", 5]);

      const t = await x.run(s.id);
      x.net.handle(() => new Response("", { status: 429, headers: { "retry-after": "400" } }));
      await x.attempt(t);
      expect(
        x.control.sent.filter((j) => j.queue === "reports.deliver").at(-1)?.options.startAfter,
      ).toBe(400);
    });

    test("one rejected recipient: the others are delivered once", async () => {
      const s = await make([mail(["a@out.io", "bad@out.io", "c@out.io"])]);
      const id = await x.run(s.id);
      x.smtp.script((c) => (/RCPT TO:<bad@/i.test(c) ? "550 no such user" : null));
      expect((await x.attempt(id)).map((d) => [d.target, d.status])).toEqual([
        ["a@out.io", "delivered"],
        ["bad@out.io", "failed"],
        ["c@out.io", "delivered"],
      ]);
      await x.attempt(id);
      expect(x.smtp.mails.flatMap((q) => q.to)).toEqual(["a@out.io", "c@out.io"]);
    });

    test("a webhook retry keeps its delivery id", async () => {
      const s = await make([hook()]);
      const id = await x.run(s.id);
      const retried = { type: "webhook", outcome: "retry" };
      const before = deliveryAttempts.get(retried);
      x.net.handle(() => new Response("", { status: 503 }));
      await x.attempt(id);
      expect(deliveryAttempts.get(retried)).toBe(before + 1);
      x.net.handle(() => new Response(null, { status: 204 }));
      await x.attempt(id);
      const ids = x.hooks().map((r) => r.headers["x-quackui-delivery"]);
      expect(ids).toHaveLength(2);
      expect(ids[0]).toBe(ids[1] ?? "");
    });

    test("an unexpected error is retried and tells nothing", async () => {
      const s = await make([hook()]);
      const id = await x.run(s.id);
      x.net.network.resolve = ((real) => async () => {
        x.net.network.resolve = real;
        throw new TypeError("internal secret detail");
      })(x.net.network.resolve);
      const [row] = await x.attempt(id);
      expect(row.status).toBe("pending");
      expect(JSON.stringify(await history(id))).not.toContain("secret detail");
    });
  });

  describe("send, retry and history", () => {
    const send = (id: string, json: object, cookie = editor.cookie) =>
      x.req(`/api/runs/${id}/deliveries`, { json, cookie });

    test("an editor sends a run; files use the sender's access and history names them", async () => {
      const id = await x.manual(report, editor.cookie);
      const r = await send(id, chat({ content: { pdf: true }, note: "FYI" }));
      expect(r.status).toBe(202);
      const [row] = await x.attempt(id);
      expect([row.trigger, row.status, row.mode]).toEqual(["manual", "delivered", "data"]);
      expect(x.net.received.map((q) => q.path)).toContain("/upload/v1/abc");
      const [d] = await history(id);
      expect(d).toMatchObject({
        trigger: "manual",
        sender: { id: editor.id, displayName: editor.name },
        schedule: null,
        target: "#sales",
      });
      expect(await x.alertOf(id)).toBeNull();
    });

    test("on a secured model the channel gets a link only", async () => {
      const m = await x.createModel(`Send ${uid()}`);
      const ed = await x.user("editor");
      const other = await x.user("editor");
      const g = await x.group(`Send ${uid()}`, [ed]);
      const h = await x.group(`Other ${uid()}`, [other]);
      await x.secure(m, { [g]: rule("UK"), [h]: rule("FR") });
      const rep = await x.createReport(ed.cookie, { modelId: m });
      const id = await x.manual(rep, ed.cookie);
      expect((await send(id, chat({ content: { pdf: true } }), ed.cookie)).status).toBe(202);
      const [row] = await x.attempt(id);
      expect([row.status, row.mode]).toEqual(["delivered", "link_only"]);
      // Results not readable: an editor with folder edit and other rows.
      for (const res of [
        await send(id, chat(), other.cookie),
        await x.req(`/api/runs/${id}/deliveries`, { cookie: other.cookie }),
        await x.req(`/api/deliveries/${row.id}/retry`, { method: "POST", cookie: other.cookie }),
      ]) {
        expect(res.status).toBe(403);
        expect(await res.text()).not.toContain("#sales");
      }
      expect(await x.rows(id)).toHaveLength(1);
    });

    test("a sender who loses access cancels their pending send", async () => {
      const sender = await x.user("editor");
      const id = await x.manual(report, sender.cookie);
      await send(id, chat({ content: { csv: ["t"] } }), sender.cookie);
      await setUser(sender, { role: "viewer" });
      const [row] = await x.attempt(id);
      expect([row.status, row.reason]).toEqual(["cancelled", "sender_not_allowed"]);
      expect(x.net.received).toEqual([]);
    });

    test("viewers get 403 for any id, real or not", async () => {
      const id = await x.manual(report, editor.cookie);
      for (const run of [id, crypto.randomUUID(), "nope"]) {
        expect((await send(run, chat(), viewer.cookie)).status).toBe(403);
        expect((await x.req(`/api/runs/${run}/deliveries`, { cookie: viewer.cookie })).status).toBe(
          403,
        );
        expect(
          (await x.req(`/api/deliveries/${run}/retry`, { method: "POST", cookie: viewer.cookie }))
            .status,
        ).toBe(403);
      }
    });

    test("view-only folder access gets 403; a hidden run 404", async () => {
      const f = (
        await readJson(
          await x.req("/api/folders", { json: { name: `H ${uid()}` }, cookie: x.admin() }),
        )
      ).folder.id;
      const own = await x.group(`Own ${uid()}`, [editor]);
      const seen = await x.group(`Seen ${uid()}`, [editor2]);
      const grant = (grants: object[]) =>
        x.req(`/api/folders/${f}/grants`, { method: "PUT", json: { grants }, cookie: x.admin() });
      await grant([
        { groupId: own, level: "edit" },
        { groupId: seen, level: "view" },
      ]);
      const rep = await x.createReport(editor.cookie, { folderId: f });
      const id = await x.manual(rep, editor.cookie);
      await send(id, chat());
      const [row] = await x.rows(id);
      const calls = async () => [
        (await send(id, chat(), editor2.cookie)).status,
        (await x.req(`/api/runs/${id}/deliveries`, { cookie: editor2.cookie })).status,
        (await x.req(`/api/deliveries/${row.id}/retry`, { method: "POST", cookie: editor2.cookie }))
          .status,
      ];
      expect(await calls()).toEqual([403, 403, 403]);
      await grant([{ groupId: own, level: "edit" }]);
      expect(await calls()).toEqual([404, 404, 404]);
    });

    test("only a run with results can be sent", async () => {
      const s = await make([]);
      const id = await x.fire(s.id);
      expect((await send(id, chat())).status).toBe(409);
      await x.req(`/api/runs/${id}/cancel`, { method: "POST", cookie: editor.cookie });
      expect((await send(id, chat())).status).toBe(409);
      const done = await x.manual(report, editor.cookie);
      expect((await send(done, chat({ channel: null }))).status).toBe(400);
      expect((await send(done, hook({ content: { pdf: true } }))).status).toBe(400);
    });

    test("a failed delivery can be retried; one whose delivery was edited is cancelled", async () => {
      const s = await make([hook()]);
      const fail = async () => {
        const id = await x.run(s.id);
        x.net.handle(() => new Response("", { status: 400 }));
        const [row] = await x.attempt(id);
        expect(row.status).toBe("failed");
        x.quiet();
        return { id, row };
      };
      const retry = (id: string) =>
        x.req(`/api/deliveries/${id}/retry`, { method: "POST", cookie: editor.cookie });
      const a = await fail();
      expect((await retry(a.row.id)).status).toBe(200);
      const [again] = await x.attempt(a.id);
      expect(again.status).toBe("delivered");
      expect((await retry(a.row.id)).status).toBe(409);
      const b = await fail();
      await x.save(s, editor.cookie, {
        deliveries: [hook({ id: s.deliveries[0].id, note: "edited" })],
      });
      expect((await retry(b.row.id)).status).toBe(200);
      const [cancelled] = await x.attempt(b.id);
      expect([cancelled.status, cancelled.reason]).toEqual(["cancelled", "delivery_changed"]);
      expect(x.hooks()).toEqual([]);
    });

    test("history holds targets, attempts and reasons, never secrets, and goes with the run", async () => {
      const s = await make([hook(), chat()]);
      const id = await x.run(s.id);
      x.net.handle(() => new Response("server says xoxb-secret-token", { status: 400 }));
      await x.attempt(id);
      const text = JSON.stringify(await history(id));
      for (const secret of ["xoxb", "url-token", "signing-secret", "server says"])
        expect(text).not.toContain(secret);
      await x.app.sql`DELETE FROM report_runs WHERE id = ${id}`;
      expect(await x.rows(id)).toEqual([]);
    });

    test("retention waits for what is still being delivered", async () => {
      const id = await x.createReport(editor.cookie);
      const s = await make([hook()], {}, editor.cookie, id);
      const old = await x.run(s.id);
      await x.run(s.id);
      const config = x.app.runs.config as Any;
      const before = config.retention;
      config.retention = 1;
      try {
        await x.app.runs.purge();
        expect(await x.rows(old)).toHaveLength(1);
        await x.attempt(old);
        await x.app.runs.purge();
        expect(await x.rows(old)).toEqual([]);
      } finally {
        config.retention = before;
      }
    });

    test("a job that was replaced meanwhile sends nothing and changes nothing", async () => {
      const s = await make([chat({ content: { csv: ["t"] } })]);
      const id = await x.run(s.id);
      const [row] = await x.rows(id);
      const exports = (x.app.deliveries as Any).exports;
      const real = exports.fromRun;
      exports.fromRun = async (...a: Any[]) => {
        await x.app.sql`UPDATE deliveries SET job_id = 'another' WHERE id = ${row.id}`;
        return real.apply(exports, a);
      };
      try {
        await x.app.deliveries.process(row.id);
      } finally {
        exports.fromRun = real;
      }
      expect(x.net.received).toEqual([]);
      expect((await x.rows(id))[0]).toMatchObject({ status: "pending", job_id: "another" });
    });
  });
});

describe.skipIf(!hasDb)("the delivery worker", () => {
  test("a fired schedule is delivered by the queue, and pending work survives a restart", async () => {
    const x = await startDeliveryApp({}, { jobs: true });
    try {
      const editor = await x.user("editor");
      const report = await x.createReport(editor.cookie);
      const s = await x.schedule(report, editor.cookie, {
        deliveries: [{ destinationId: x.hook }],
      });
      const id = await x.fire(s.id);
      await until(async () => (await x.rows(id))[0]?.status === "delivered");
      expect(x.hooks()).toHaveLength(1);

      // A job lost with the last process: its row is picked up again at startup.
      x.net.handle(() => new Response("", { status: 503 }));
      const second = await x.fire(s.id);
      await until(async () => (await x.rows(second))[0]?.next_attempt_at);
      const [row] = await x.rows(second);
      await x.app.boss?.deleteJob("reports.deliver", row.job_id);
      await x.app.sql`UPDATE deliveries SET next_attempt_at = now() WHERE id = ${row.id}`;
      // An attempt the last process was in the middle of: reconcile ends it as a retry.
      await x.app.sql`INSERT INTO delivery_attempts (delivery_id) VALUES (${row.id})`;
      const retried = { type: "webhook", outcome: "retry" };
      const before = deliveryAttempts.get(retried);
      x.quiet();
      expect(await x.app.deliveries.reconcile(true)).toBe(1);
      expect(deliveryAttempts.get(retried)).toBe(before + 1);
      await until(async () => (await x.rows(second))[0]?.status === "delivered");
      const [after] = await x.rows(second);
      expect(after.tries).toBe(2);
      expect(await x.app.deliveries.reconcile(true)).toBe(0);
    } finally {
      await x.close();
    }
  }, 90_000);
});
