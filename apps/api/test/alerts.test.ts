import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  type Any,
  alert,
  cost,
  country,
  type DeliveryApp,
  day,
  definition,
  qty,
  startDeliveryApp,
  type U,
  WRITE,
} from "./delivery-fixture.ts";
import { hasDb, readJson } from "./harness.ts";

describe.skipIf(!hasDb)("schedule alerts", () => {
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
  const make = (a: object | null = {}, json: object = {}, cookie = editor.cookie, id = report) =>
    x.schedule(id, cookie, {
      deliveries: [hook({ failureNotices: true })],
      ...(a ? { alert: alert(a) } : {}),
      ...json,
    });
  /** Runs a turn whose measure is `n` and returns each row's status, trigger and reason. */
  const turn = async (s: Any, n: number | null) => {
    x.value(n);
    const id = await x.run(s.id);
    return { id, rows: await x.rows(id) };
  };
  const statuses = async (s: Any, values: (number | null)[]) => {
    const out: string[] = [];
    for (const n of values) out.push((await turn(s, n)).rows[0].status);
    return out;
  };
  const state = async (s: Any) =>
    (
      await x.app.sql`SELECT alert_state_key, alert_last_known, alert_blocked FROM report_schedules
        WHERE id = ${s.id}`
    )[0];
  const listed = async (id: string, cookie: string, rep = report) =>
    (
      (await readJson(await x.req(`/api/reports/${rep}/schedules`, { cookie }))).schedules as Any[]
    ).find((s) => s.id === id);

  describe("definition", () => {
    test("an alert is saved, described in words and kept when left out", async () => {
      const s = await make();
      expect(s).toMatchObject({
        alert: alert(),
        alertProblem: null,
      });
      expect(s.alertText).toStartWith("Returns: ");
      expect(s.alertText).toContain("greater than 100");
      const same = (await readJson(await x.save(s, editor.cookie))).schedule;
      expect(same.alert).toEqual(alert());
      expect(same.deliveries).toEqual(s.deliveries);
      const gone = (await readJson(await x.save(s, editor.cookie, { alert: null }))).schedule;
      expect(gone.alert).toBeNull();
    });

    test("a gauge's value can be watched", async () => {
      const id = await x.createReport(editor.cookie, {
        definition: {
          filters: [],
          blocks: [
            {
              id: "t",
              type: "chart",
              chart: "gauge",
              bindings: { values: [{ id: "v", field: qty }] },
              layout: { x: 0, y: 0, w: 400, h: 300 },
            },
          ],
        },
      });
      const s = await make({}, {}, editor.cookie, id);
      const { rows, id: runId } = await turn(s, 130);
      expect(rows[0]).toMatchObject({ status: "pending", trigger: "alert" });
      expect((await x.alertOf(runId)).outcome).toBe("true");
    });

    test("what doesn't fit is refused", async () => {
      for (const bad of [
        alert({ measure: country }),
        alert({ measure: "m:nope" }),
        alert({ blockId: "nope" }),
        alert({ blockId: "u" }),
        alert({ op: "between", values: [5, 1] }),
        alert({ op: "between", values: [5] }),
      ])
        await expect(make(null, { alert: bad })).rejects.toMatchObject({ status: 400 });
    });

    test("an alert needs a delivery", async () => {
      await expect(x.schedule(report, editor.cookie, { alert: alert() })).rejects.toMatchObject({
        status: 400,
      });
      const s = await make();
      expect((await x.save(s, editor.cookie, { deliveries: [] })).status).toBe(400);
      expect((await x.save(s, editor.cookie, { deliveries: [], alert: null })).status).toBe(200);
    });

    test("a block removed later: the run still runs, and the schedule says so", async () => {
      const id = await x.createReport(editor.cookie);
      const s = await make({}, {}, editor.cookie, id);
      const def = definition();
      const r = await x.req(`/api/reports/${id}`, {
        method: "PUT",
        json: { name: `R ${id}`, definition: { ...def, blocks: [def.blocks[1]] }, revision: 1 },
        cookie: editor.cookie,
      });
      expect(r.status).toBe(200);
      const { id: runId, rows } = await turn(s, 200);
      const [run] = await x.app.sql`SELECT status FROM report_runs WHERE id = ${runId}`;
      expect(run.status).toBe("succeeded");
      expect(await x.alertOf(runId)).toMatchObject({ outcome: "not_evaluated", reason: "invalid" });
      expect(rows[0].trigger).toBe("alert_notice");
      expect((await listed(s.id, editor.cookie, id)).alertProblem).toContain("no longer");
      // It can still be turned off as it stands.
      expect((await x.save(s, editor.cookie, { alert: s.alert, enabled: false })).status).toBe(200);
      expect((await x.save(s, editor.cookie, { alert: s.alert })).status).toBe(400);
    });
  });

  describe("sectioned and content blocks", () => {
    const sectioned = (block: object = {}) => ({
      filters: [],
      tabs: [{ id: "tab1", name: "By country", section: { field: country, dir: "asc" } }],
      blocks: [
        { ...definition().blocks[0], tabId: "tab1", columns: [day, qty], ...block },
        {
          id: "n",
          tabId: "tab1",
          type: "text",
          markdown: "Hi",
          layout: { x: 0, y: 400, w: 200, h: 100 },
        },
      ],
    });
    /** Answers with `n` sections of one row each, the last one's value being `last`. */
    const sections = (n: number, last: number, extra: object = {}) => {
      x.control.tweak = (r, spec) => {
        if (spec.partition !== country) return r;
        return {
          ...r,
          rows: Array.from({ length: n }, (_, i) => [
            `C${String(i).padStart(4, "0")}`,
            "2026-01-01",
            i === n - 1 ? last : 1,
          ]),
          rowCount: n,
          limitedPartitions: [],
          ...extra,
        };
      };
    };

    test("a match past the 100th section is found", async () => {
      const id = await x.createReport(editor.cookie, { definition: sectioned() });
      const s = await make({}, {}, editor.cookie, id);
      sections(150, 500);
      const runId = await x.run(s.id);
      expect(await x.alertOf(runId)).toMatchObject({ outcome: "true" });
      sections(150, 5);
      expect(await x.alertOf(await x.run(s.id))).toMatchObject({ outcome: "false" });
    });

    test("a cut section, like a cut result, can't say no", async () => {
      const id = await x.createReport(editor.cookie, { definition: sectioned({ limit: 1 }) });
      const s = await make({}, {}, editor.cookie, id);
      sections(3, 5, { limitedPartitions: ["C0000"] });
      expect(await x.alertOf(await x.run(s.id))).toMatchObject({
        outcome: "not_evaluated",
        reason: "incomplete",
      });
      sections(3, 5);
      expect(await x.alertOf(await x.run(s.id))).toMatchObject({ outcome: "false" });
      // The server's limit left rows out.
      sections(3, 5, { truncated: true });
      expect(await x.alertOf(await x.run(s.id))).toMatchObject({ outcome: "not_evaluated" });
      sections(3, 500, { truncated: true });
      expect(await x.alertOf(await x.run(s.id))).toMatchObject({ outcome: "true" });
    });

    test("text can't be watched or sent as data; a file of the report still goes", async () => {
      const id = await x.createReport(editor.cookie, { definition: sectioned() });
      await expect(make({ blockId: "n" }, {}, editor.cookie, id)).rejects.toMatchObject({
        status: 400,
      });
      for (const content of [{ csv: ["n"] }, { data: ["n"] }])
        await expect(
          x.schedule(id, editor.cookie, { deliveries: [hook({ content })] }),
        ).rejects.toMatchObject({ status: 400 });
      const s = await x.schedule(id, editor.cookie, {
        deliveries: [
          hook({ content: { data: ["t"] } }),
          { destinationId: x.mail, recipients: ["a@out.io"], content: { xlsx: true, pdf: true } },
          { destinationId: x.mail, recipients: ["b@out.io"] },
        ],
      });
      const runId = await x.run(s.id);
      expect((await x.attempt(runId)).map((r) => r.status)).toEqual([
        "delivered",
        "delivered",
        "delivered",
      ]);
      expect(x.mailTo("a@out.io")?.attachments).toHaveLength(2);
      expect(x.mailTo("b@out.io")?.attachments).toEqual([]);
      // Whole words only, as headers and boundaries hold random tokens.
      const link = x.mailTo("b@out.io")?.text ?? "";
      expect(link).toContain("http");
      expect(link).not.toMatch(/(^|[\s>])(UK|FR)([\s<,.]|$)/m);
      expect(link).not.toContain("By country");
      const rows = JSON.stringify(x.hookBodies().at(-1));
      expect(rows).toContain("UK");
      expect(rows).toContain("FR");
    });

    test("a report of only text: the failed run sends its link-only notice", async () => {
      const id = await x.createReport(editor.cookie, {
        definition: { ...sectioned(), blocks: [sectioned().blocks[1]] },
      });
      const s = await x.schedule(id, editor.cookie, {
        deliveries: [hook({ failureNotices: true })],
      });
      const runId = await x.run(s.id);
      const [run] = await x.app.sql`SELECT status, error_code FROM report_runs WHERE id = ${runId}`;
      expect(run).toEqual({ status: "failed", error_code: "nothing_to_run" });
      await x.attempt(runId);
      expect(x.hookBodies().at(-1)).not.toHaveProperty("blocks");
    });
  });

  describe("when it delivers", () => {
    test("on_change: true, true sends once", async () => {
      const s = await make();
      expect(await statuses(s, [150, 150])).toEqual(["pending", "not_sent"]);
    });
    test("on_change: true, false, true sends twice", async () => {
      const s = await make();
      expect(await statuses(s, [150, 50, 150])).toEqual(["pending", "not_sent", "pending"]);
    });
    test("on_change: false first, then true", async () => {
      const s = await make();
      expect(await statuses(s, [50, 150])).toEqual(["not_sent", "pending"]);
    });
    test("every_time sends on each true", async () => {
      const s = await make({ mode: "every_time" });
      expect(await statuses(s, [150, 150, 50])).toEqual(["pending", "pending", "not_sent"]);
    });

    test("a failure in between changes nothing: only the first sends", async () => {
      const s = await make();
      expect((await turn(s, 150)).rows[0].status).toBe("pending");
      x.failQuery();
      const id = await x.run(s.id);
      expect(await x.alertOf(id)).toMatchObject({
        outcome: "not_evaluated",
        reason: "block_failed",
      });
      expect((await turn(s, 150)).rows[0]).toMatchObject({
        status: "not_sent",
        reason: "alert_already_true",
      });
    });

    test("history says why nothing was sent", async () => {
      const s = await make();
      expect((await turn(s, 50)).rows[0].reason).toBe("alert_false");
    });

    test("one row over the line is true; empty values and no rows are false", async () => {
      const s = await make({ values: [75], mode: "every_time" });
      const id = await x.run(s.id); // real data: UK 50, FR 80
      expect(await x.alertOf(id)).toMatchObject({
        outcome: "true",
        matchCount: 1,
        matches: [{ labels: [{ value: "FR" }], value: "80" }],
      });
      expect(await x.alertOf((await turn(s, null)).id)).toMatchObject({ outcome: "false" });
      x.control.tweak = (r) => ({ ...r, rows: [], rowCount: 0 });
      expect(await x.alertOf(await x.run(s.id))).toMatchObject({ outcome: "false" });
    });

    test("a truncated result is unknown without a match and true with one", async () => {
      const s = await make({ mode: "every_time" });
      x.control.tweak = (r) => ({ ...r, truncated: true });
      expect(await x.alertOf(await x.run(s.id))).toMatchObject({
        outcome: "not_evaluated",
        reason: "incomplete",
      });
      const t = await make({ mode: "every_time", values: [75] });
      expect(await x.alertOf(await x.run(t.id))).toMatchObject({ outcome: "true" });
    });

    test("a table's own Max rows cutting rows is unknown, through the real query", async () => {
      const def = definition();
      const id = await x.createReport(editor.cookie, {
        definition: {
          ...def,
          blocks: [{ ...def.blocks[0], sort: [{ field: qty, dir: "asc" }], limit: 1 }],
        },
      });
      const s = await make({ values: [75] }, {}, editor.cookie, id);
      expect(await x.alertOf(await x.run(s.id))).toMatchObject({
        outcome: "not_evaluated",
        reason: "incomplete",
      });
    });

    test("it doesn't matter whether the run keeps the rows", async () => {
      const s = await make({ mode: "every_time", values: [75] });
      const max = x.app.runs.config.maxBytes;
      x.app.runs.config.maxBytes = 1;
      try {
        const id = await x.run(s.id);
        const kept = await x.app.sql`SELECT result_omitted FROM run_queries WHERE run_id = ${id}`;
        expect(kept.every((q: Any) => q.result_omitted)).toBe(true);
        expect(await x.alertOf(id)).toMatchObject({ outcome: "true", matchCount: 1 });
      } finally {
        x.app.runs.config.maxBytes = max;
      }
    });
  });

  describe("state", () => {
    test("another owner starts afresh", async () => {
      const s = await make();
      expect(await statuses(s, [150])).toEqual(["pending"]);
      expect((await x.save(s, editor2.cookie)).status).toBe(200);
      expect(await statuses(s, [150])).toEqual(["pending"]);
    });

    test("so do a changed alert, changed answers and a saved report", async () => {
      const id = await x.createReport(editor.cookie, {
        definition: definition({
          filters: [
            {
              id: "p1",
              field: country,
              op: "in",
              values: [],
              prompt: { label: "Country", required: false },
            },
          ],
        }),
      });
      const s = await make({}, {}, editor.cookie, id);
      expect(await statuses(s, [150, 150])).toEqual(["pending", "not_sent"]);
      await x.save(s, editor.cookie, { alert: alert({ values: [90] }) });
      expect(await statuses(s, [150, 150])).toEqual(["pending", "not_sent"]);
      await x.save(s, editor.cookie, { answers: { p1: ["UK"] } });
      expect(await statuses(s, [150, 150])).toEqual(["pending", "not_sent"]);
      const full = (await readJson(await x.req(`/api/reports/${id}`, { cookie: editor.cookie })))
        .report;
      const saved = await x.req(`/api/reports/${id}`, {
        method: "PUT",
        json: {
          name: `${full.name} 2`,
          definition: full.definition,
          revision: full.revision,
          ...WRITE,
        },
        cookie: editor.cookie,
      });
      expect(saved.status).toBe(200);
      expect(await statuses(s, [150, 150])).toEqual(["pending", "not_sent"]);
      // A save that changes none of them keeps the last known outcome.
      await x.save({ ...s, answers: { p1: ["UK"] } }, editor.cookie, { name: `${s.name} b` });
      expect(await statuses(s, [150])).toEqual(["not_sent"]);
    });

    test("so does changed row access, without any edit", async () => {
      const m = await x.createModel(`Shop ${crypto.randomUUID().slice(0, 6)}`);
      const g = await x.group(`G ${crypto.randomUUID().slice(0, 6)}`, [editor]);
      const rule = (v: string) => ({ conditions: [{ dimension: country, values: [v] }] });
      await x.secure(m, { [g]: rule("UK") });
      const id = await x.createReport(editor.cookie, { modelId: m });
      const s = await make(
        {},
        { deliveries: [{ destinationId: x.mail, recipients: [editor.email] }] },
        editor.cookie,
        id,
      );
      expect(await statuses(s, [150, 150])).toEqual(["pending", "not_sent"]);
      const r = await x.req(`/api/models/${m}/row-rules/${g}`, {
        method: "PUT",
        json: rule("FR"),
        cookie: x.admin(),
      });
      expect(r.ok).toBe(true);
      expect(await statuses(s, [150])).toEqual(["pending"]);
    });

    test("an edit during a run: no alert message, no last known outcome", async () => {
      const s = await make();
      x.value(150);
      let edited = false;
      x.control.before = async () => {
        if (edited) return;
        edited = true;
        expect((await x.save(s, editor.cookie, { alert: alert({ values: [1] }) })).status).toBe(
          200,
        );
      };
      const id = await x.run(s.id);
      expect(edited).toBe(true);
      const rows = await x.rows(id);
      expect(rows.map((d) => [d.status, d.reason])).toEqual([["not_sent", "schedule_changed"]]);
      expect(x.control.sent.filter((j) => j.queue === "reports.deliver")).toEqual([]);
      expect(await state(s)).toEqual({
        alert_state_key: null,
        alert_last_known: null,
        alert_blocked: false,
      });
      x.control.before = null;
      expect((await turn(s, 150)).rows[0].status).toBe("pending");
    });

    test("manual runs evaluate nothing and change no state", async () => {
      const s = await make();
      await turn(s, 50);
      const before = await state(s);
      x.value(150);
      const id = await x.manual(report, editor.cookie);
      expect(await x.alertOf(id)).toBeNull();
      expect(await x.rows(id)).toEqual([]);
      expect(await state(s)).toEqual(before);
    });

    test("a moving period keeps the last known outcome", async () => {
      const id = await x.createReport(editor.cookie, {
        definition: definition({
          filters: [{ id: "f1", field: day, op: "in_period", values: ["today"] }],
        }),
      });
      const s = await make({}, {}, editor.cookie, id);
      const [first] = [await turn(s, 150)];
      expect(first.rows[0].status).toBe("pending");
      const periods = async (runId: string) =>
        JSON.stringify(
          (await x.app.sql`SELECT resolved_periods FROM report_runs WHERE id = ${runId}`)[0],
        );
      expect(await periods(first.id)).toContain("today");
      // The next turn resolves to another day.
      x.control.tweak = (r) => ({
        ...r,
        rows: [r.columns.map((c) => (c.id === qty ? 150 : "UK"))],
        rowCount: 1,
      });
      const job = await x.fire(s.id);
      await x.app.sql`UPDATE report_runs SET as_of = now() WHERE id = ${job}`;
      const real = x.app.runs as Any;
      const inner = real.queries;
      real.queries = {
        loadPinned: inner.loadPinned.bind(inner),
        prepare: (l: Any, spec: Any, asOf: Date) =>
          inner.prepare(l, spec, new Date(asOf.getTime() + 3 * 86_400_000)),
      };
      try {
        await x.app.runs.execute(job);
      } finally {
        real.queries = inner;
      }
      expect(await periods(job)).not.toBe(await periods(first.id));
      expect((await x.rows(job))[0]).toMatchObject({
        status: "not_sent",
        reason: "alert_already_true",
      });
    });
  });

  describe("problems", () => {
    test("one notice until it has been evaluated again", async () => {
      const s = await make();
      const kinds: string[] = [];
      const bad = async () => {
        x.failQuery();
        kinds.push((await x.rows(await x.run(s.id)))[0].trigger);
      };
      await bad();
      await bad();
      await bad();
      expect(kinds).toEqual(["alert_notice", "alert", "alert"]);
      await turn(s, 50);
      await bad();
      expect(kinds.at(-1)).toBe("alert_notice");
    });

    test("only deliveries with failure notices on get one, and it holds no data", async () => {
      const s = await make(
        {},
        { deliveries: [hook({ failureNotices: true, note: "Hi" }), hook()] },
      );
      x.failQuery();
      const id = await x.run(s.id);
      const rows = await x.attempt(id);
      expect(rows.map((d) => [d.trigger, d.status])).toEqual([
        ["alert_notice", "delivered"],
        ["alert", "not_sent"],
      ]);
      expect(x.hookBodies()).toHaveLength(1);
      const [b] = x.hookBodies();
      expect(b.event).toBe("run.attention");
      expect(Object.keys(b).sort()).toEqual(
        ["deliveryId", "event", "link", "note", "report", "run", "schedule", "version"].sort(),
      );
      expect(JSON.stringify(b)).not.toContain("boom");
    });

    test("a failed run sends one notice, not two", async () => {
      const def = definition();
      const id = await x.createReport(editor.cookie, {
        definition: { ...def, blocks: [def.blocks[0]] },
      });
      const s = await make({}, {}, editor.cookie, id);
      x.failQuery();
      const runId = await x.run(s.id);
      const rows = await x.rows(runId);
      expect(rows.map((d) => d.trigger)).toEqual(["failure"]);
      expect(await x.alertOf(runId)).toMatchObject({
        outcome: "not_evaluated",
        reason: "run_failed",
      });
      expect((await state(s)).alert_last_known).toBeNull();
    });

    test("cancelled and skipped runs record why, and send nothing", async () => {
      const s = await make();
      const queued = await x.fire(s.id);
      const skipped = await x.fire(s.id);
      expect(await x.alertOf(skipped)).toMatchObject({
        outcome: "not_evaluated",
        reason: "run_skipped",
      });
      expect((await x.alertOf(skipped)).condition).toContain("greater than 100");
      await x.req(`/api/runs/${queued}/cancel`, { method: "POST", cookie: editor.cookie });
      expect(await x.alertOf(queued)).toMatchObject({
        outcome: "not_evaluated",
        reason: "run_cancelled",
      });
      expect([...(await x.rows(queued)), ...(await x.rows(skipped))]).toEqual([]);
    });
  });

  describe("who sees it", () => {
    test("a message with data states the condition, count and up to ten values", async () => {
      const s = await make(
        { values: [75] },
        { deliveries: [{ destinationId: x.mail, recipients: [editor.email] }] },
      );
      const id = await x.run(s.id);
      expect((await x.attempt(id))[0]).toMatchObject({ status: "delivered", mode: "data" });
      const m = x.mailTo(editor.email);
      expect(m?.headers.some((h) => h.startsWith("Subject: Alert:"))).toBe(true);
      expect(m?.text).toContain("greater than 75");
      expect(m?.text).toContain("1 value meets it");
      expect(m?.text).toContain("FR");
    });

    test("an account that may not read the run gets a link and no alert", async () => {
      const f = (
        await readJson(
          await x.req("/api/folders", {
            json: { name: `P ${crypto.randomUUID().slice(0, 6)}` },
            cookie: x.admin(),
          }),
        )
      ).folder.id;
      const g = await x.group(`E ${crypto.randomUUID().slice(0, 6)}`, [editor]);
      await x.req(`/api/folders/${f}/grants`, {
        method: "PUT",
        json: { grants: [{ groupId: g, level: "edit" }] },
        cookie: x.admin(),
      });
      const id = await x.createReport(editor.cookie, { folderId: f });
      const s = await make(
        { values: [75] },
        { deliveries: [{ destinationId: x.mail, recipients: [viewer.email] }] },
        editor.cookie,
        id,
      );
      const runId = await x.run(s.id);
      expect((await x.attempt(runId))[0]).toMatchObject({
        status: "delivered",
        mode: "link_only",
        mode_reason: "recipient_not_allowed",
      });
      const m = x.mailTo(viewer.email);
      const all = `${m?.headers.join("\n")}\n${m?.text}`;
      // As words: the raw message also holds random ids.
      for (const secret of ["Alert", "greater", "75", "FR", "80", "meets"])
        expect(all).not.toMatch(new RegExp(`\\b${secret}\\b`));
      expect(all).toContain(`/runs/${runId}`);
    });

    test("a caller whose rows differ gets no outcome anywhere", async () => {
      const m = await x.createModel(`Vis ${crypto.randomUUID().slice(0, 6)}`);
      const uk = await x.group(`UK ${crypto.randomUUID().slice(0, 6)}`, [editor]);
      const fr = await x.group(`FR ${crypto.randomUUID().slice(0, 6)}`, [viewer, editor2]);
      const rule = (v: string) => ({ conditions: [{ dimension: country, values: [v] }] });
      await x.secure(m, { [uk]: rule("UK"), [fr]: rule("FR") });
      const id = await x.createReport(editor.cookie, { modelId: m });
      const s = await make(
        { values: [10] },
        { deliveries: [{ destinationId: x.mail, recipients: [editor.email] }] },
        editor.cookie,
        id,
      );
      const runId = await x.run(s.id);
      expect((await x.alertOf(runId)).outcome).toBe("true");
      expect((await listed(s.id, editor.cookie, id)).lastAlert).toMatchObject({
        runId,
        outcome: "true",
      });
      const own = (await readJson(await x.req(`/api/runs/${runId}`, { cookie: editor.cookie })))
        .run;
      expect(own.alert).toMatchObject({ outcome: "true", matchCount: 1 });
      expect(own.canSend).toBe(true);
      for (const u of [viewer, editor2]) {
        const detail = await (await x.req(`/api/runs/${runId}`, { cookie: u.cookie })).text();
        expect(JSON.parse(detail).run).toMatchObject({
          alert: null,
          canSend: false,
          dataWithheld: true,
        });
        expect(detail).not.toContain('"outcome"');
        const l = await listed(s.id, u.cookie, id);
        expect(l.lastAlert).toBeNull();
        const runs = await (await x.req(`/api/runs?reportId=${id}`, { cookie: u.cookie })).text();
        expect(runs).not.toContain("alert");
        expect((await x.req(`/api/runs/${runId}/deliveries`, { cookie: u.cookie })).status).toBe(
          403,
        );
      }
      // An outcome belongs to the alert it was judged by.
      await x.save(s, editor.cookie, { alert: { ...s.alert, values: [99] } });
      expect((await listed(s.id, editor.cookie, id)).lastAlert).toBeNull();
      // Recipients aren't shown to those who can't change the schedule.
      expect(await listed(s.id, viewer.cookie, id)).not.toHaveProperty("deliveries");
    });
  });

  test("an alert on a calculation fires through a scheduled run, naming it", async () => {
    const base = definition();
    const calc = {
      id: "rc:margin",
      label: "Margin %",
      role: "measure",
      formula: `([${qty}] - [${cost}]) / [${qty}] * 100`,
    };
    const id = await x.createReport(editor.cookie, {
      definition: {
        ...base,
        calculations: [calc],
        blocks: [{ ...base.blocks[0], columns: [country, "rc:margin"] }],
      },
    });
    const s = await make(
      { measure: "rc:margin", op: "lt", values: [10] },
      { deliveries: [hook()] },
      editor.cookie,
      id,
    );
    expect(s.alertText).toContain("Margin % less than 10");
    const runId = await x.run(s.id); // UK: (50 - 46) / 50 = 8%
    expect(await x.alertOf(runId)).toMatchObject({
      outcome: "true",
      matchCount: 1,
      matches: [{ labels: [{ value: "UK" }] }],
    });
    await x.attempt(runId);
    expect(x.hookBodies()[0].alert.condition).toContain("Margin %");
  });
});
