import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RenderError, type Renderer, type RenderJob } from "../src/render.ts";
import { createHandler, jobTimeout } from "../src/server.ts";
import { escapeHtml, footerTemplate, headerTemplate, PRINT_SCALE } from "../src/template.ts";
import { bearerMatches, readToken } from "../src/token.ts";
import { payload, post } from "./helpers.ts";

class FakeRenderer implements Renderer {
  jobs: RenderJob[] = [];
  notReady: string | null = null;
  outcome: Error | null = null;
  notReadyReason() {
    return this.notReady;
  }
  async render(job: RenderJob) {
    this.jobs.push(job);
    if (this.outcome) throw this.outcome;
    return new TextEncoder().encode("%PDF-1.4 fake");
  }
  async close() {}
}

const dir = mkdtempSync(join(tmpdir(), "renderer-test-"));
const tokenFile = join(dir, "token");
const fake = new FakeRenderer();
let server: ReturnType<typeof Bun.serve>;
let url: string;
const auth = { authorization: "Bearer s3cret-token" };

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch: createHandler({
      renderer: fake,
      token: { file: tokenFile },
      maxBodyBytes: 4096,
      maxTimeoutMs: 120_000,
    }),
  });
  url = `http://127.0.0.1:${server.port}`;
});
afterAll(() => {
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

describe("token", () => {
  test("refuses every job while the token file is missing, then accepts once it appears", async () => {
    rmSync(tokenFile, { force: true });
    let res = await post(url, payload(), auth);
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("renderer_not_ready");
    const health = await (await fetch(`${url}/healthz`)).json();
    expect(health).toEqual({ ok: true, token: false, page: true });

    writeFileSync(tokenFile, "s3cret-token\n");
    res = await post(url, payload(), auth);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect((await (await fetch(`${url}/healthz`)).json()).token).toBe(true);
  });

  test("a missing or wrong token is 401", async () => {
    writeFileSync(tokenFile, "s3cret-token\n");
    const attempts: Record<string, string>[] = [
      {},
      { authorization: "Bearer nope" },
      { authorization: "s3cret-token" },
    ];
    for (const headers of attempts) {
      const res = await post(url, payload(), headers);
      expect(res.status).toBe(401);
      expect((await res.json()).error.code).toBe("unauthorized");
    }
  });

  test("the environment wins over the file", async () => {
    expect(await readToken({ env: "from-env", file: tokenFile })).toBe("from-env");
    expect(await readToken({ env: "", file: tokenFile })).toBe("s3cret-token");
    expect(await readToken({ file: join(dir, "absent") })).toBeNull();
    expect(bearerMatches("Bearer abc", "abc")).toBe(true);
    expect(bearerMatches("Bearer abcd", "abc")).toBe(false);
    expect(bearerMatches(null, "abc")).toBe(false);
  });
});

describe("requests", () => {
  beforeAll(() => writeFileSync(tokenFile, "s3cret-token"));

  test("a body over the limit is 413", async () => {
    const big = payload({ title: "x".repeat(5000) });
    const res = await post(url, big, auth);
    expect(res.status).toBe(413);
    expect((await res.json()).error.code).toBe("payload_too_large");
  });

  test("a body that is not a payload is 400", async () => {
    expect((await post(url, "{nope", auth)).status).toBe(400);
    expect((await post(url, { title: 1 }, auth)).status).toBe(400);
  });

  test("the timeout header is passed on, capped", async () => {
    fake.jobs = [];
    await post(url, payload(), { ...auth, "x-quackui-timeout-ms": "5000" });
    await post(url, payload(), { ...auth, "x-quackui-timeout-ms": "999999999" });
    await post(url, payload(), auth);
    expect(fake.jobs.map((j) => j.timeoutMs)).toEqual([5000, 120_000, 120_000]);
    expect(jobTimeout("abc", 10)).toBe(10);
    expect(jobTimeout("0", 10)).toBe(10);
  });

  test("render errors map to their status", async () => {
    const cases: Array<[RenderError, number, string]> = [
      [new RenderError("render_timeout", "slow"), 504, "render_timeout"],
      [new RenderError("render_failed", "chart exploded"), 422, "render_failed"],
      [new RenderError("renderer_not_ready", "no page"), 503, "renderer_not_ready"],
    ];
    for (const [err, status, code] of cases) {
      fake.outcome = err;
      const res = await post(url, payload(), auth);
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ error: { code, message: err.message } });
    }
    fake.outcome = null;
  });

  test("a missing render page is 503", async () => {
    fake.notReady = "the render page is missing";
    const res = await post(url, payload(), auth);
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("renderer_not_ready");
    expect((await (await fetch(`${url}/healthz`)).json()).page).toBe(false);
    fake.notReady = null;
  });

  test("unknown paths are 404", async () => {
    expect((await fetch(`${url}/`)).status).toBe(404);
    expect((await fetch(`${url}/render`)).status).toBe(404);
  });
});

describe("print templates", () => {
  test("the header escapes the title and data time", () => {
    const html = headerTemplate("<img src=x onerror=alert(1)> & co", "<b>");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt; &amp; co");
    expect(html).toContain("Data as of &lt;b&gt;");
    expect(html).not.toContain("<img");
    expect(headerTemplate("R", "2026-11-28T18:14:59Z")).toContain("2026-11-28 18:14 UTC");
    expect(escapeHtml(`"'`)).toBe("&quot;&#39;");
  });

  test("the footer numbers pages, and a 1120px page fits A4 landscape", () => {
    expect(footerTemplate()).toContain(
      '<span class="pageNumber"></span> of <span class="totalPages">',
    );
    expect(PRINT_SCALE).toBeGreaterThan(0.92);
    expect(PRINT_SCALE).toBeLessThan(0.94);
  });
});
