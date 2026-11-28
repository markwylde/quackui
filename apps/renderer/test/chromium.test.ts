// Drives real Chromium with its sandbox on, so it runs only inside the renderer image under its
// Compose security settings (`scripts/renderer-test.sh`). Another machine's Chromium proves nothing
// about that, so elsewhere these tests are skipped even where one is installed.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type BlockedRequest, ChromiumRenderer } from "../src/render.ts";
import { createHandler } from "../src/server.ts";
import { pageCount, payload, post } from "./helpers.ts";

const chromium = process.env.QUACKUI_CHROMIUM_PATH ?? "/usr/bin/chromium";
const available = process.env.QUACKUI_RENDERER_IMAGE_TESTS === "1";
const auth = { authorization: "Bearer chromium-test" };

async function sandboxState(pid: string): Promise<{ nspid: number; filters: number }> {
  const status = await Bun.file(`/proc/${pid}/status`).text();
  const nspid = /^NSpid:\s*(.*)$/m.exec(status)?.[1]?.trim().split(/\s+/).length ?? 0;
  const filters = Number(/^Seccomp_filters:\s*(\d+)/m.exec(status)?.[1] ?? 0);
  return { nspid, filters };
}

describe.skipIf(!available)("chromium renderer", () => {
  const blocked: BlockedRequest[] = [];
  let renderer: ChromiumRenderer;
  let server: ReturnType<typeof Bun.serve>;
  let url: string;

  beforeAll(() => {
    renderer = new ChromiumRenderer({
      executablePath: chromium,
      distDir: join(import.meta.dir, "fixtures"),
      concurrency: 2,
      onBlocked: (r) => blocked.push(r),
    });
    server = Bun.serve({
      port: 0,
      idleTimeout: 0,
      fetch: createHandler({
        renderer,
        token: { env: "chromium-test", file: "/nonexistent" },
        maxBodyBytes: 8 * 1024 * 1024,
        maxTimeoutMs: 60_000,
      }),
    });
    url = `http://127.0.0.1:${server.port}`;
  });
  afterAll(async () => {
    server.stop(true);
    await renderer.close();
  });

  test("prints an A4 landscape PDF", async () => {
    const res = await post(url, payload(), auth);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    const pdf = new Uint8Array(await res.arrayBuffer());
    expect(Buffer.from(pdf.subarray(0, 5)).toString()).toBe("%PDF-");
    expect(pageCount(pdf)).toBe(1);
    // A4 landscape in points.
    expect(Buffer.from(pdf).toString("latin1")).toMatch(/\/MediaBox \[0 0 841\.\d+ 595\.\d+\]/);
  }, 60_000);

  test("external requests are blocked and the page still renders", async () => {
    blocked.length = 0;
    const res = await post(url, payload({}, "external"), auth);
    expect(res.status).toBe(200);
    expect(blocked.map((b) => b.url)).toEqual(
      expect.arrayContaining(["http://example.com/x.png", "https://example.com/beacon"]),
    );
    // The page's own stylesheet came from the build directory, so it was not blocked.
    expect(blocked.some((b) => b.url.includes("fixture.css"))).toBe(false);
  }, 60_000);

  test("an inline data: asset is drawn", async () => {
    // 2x2 red PNG.
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAwMDAxMDAAAAeBQIBN8iE9AAAAABJRU5ErkJggg==";
    const res = await post(
      url,
      payload({ assets: { logo: { type: "image/png", data: png } } }, "asset"),
      auth,
    );
    expect(res.status).toBe(200);
    const text = Buffer.from(await res.arrayBuffer()).toString("latin1");
    expect(text).toMatch(/\/Subtype\s*\/Image/);
  }, 60_000);

  test("a page error is 422 with its message", async () => {
    const res = await post(url, payload({}, "fail"), auth);
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error.code).toBe("render_failed");
    expect(body.error.message).toContain("chart template exploded");
  }, 60_000);

  test("a job past its time is 504, and the renderer keeps working", async () => {
    const res = await post(url, payload({}, "slow"), { ...auth, "x-quackui-timeout-ms": "1500" });
    expect(res.status).toBe(504);
    expect((await res.json()).error.code).toBe("render_timeout");
    expect((await post(url, payload(), auth)).status).toBe(200);
  }, 60_000);

  test("a long page prints over several pages", async () => {
    const res = await post(url, payload({ maxRows: 600 }, "long"), auth);
    expect(res.status).toBe(200);
    expect(pageCount(new Uint8Array(await res.arrayBuffer()))).toBeGreaterThan(5);
  }, 60_000);

  test("a client that disconnects frees its slot", async () => {
    const ac = new AbortController();
    const slow = post(url, payload({}, "slow"), auth, ac.signal).catch(() => null);
    const slow2 = post(url, payload({}, "slow"), auth, ac.signal).catch(() => null);
    await Bun.sleep(1000);
    ac.abort();
    await Promise.all([slow, slow2]);
    // Both slots were held by the aborted jobs; a new job only runs if they were released.
    const res = await post(url, payload(), { ...auth, "x-quackui-timeout-ms": "20000" });
    expect(res.status).toBe(200);
  }, 60_000);

  test("Chromium's sandbox is on", async () => {
    expect((await post(url, payload(), auth)).status).toBe(200);
    const own = await sandboxState("self");
    const renderers: Array<{ nspid: number; filters: number }> = [];
    for (const pid of await Array.fromAsync(
      new Bun.Glob("[0-9]*").scan({ cwd: "/proc", onlyFiles: false }),
    )) {
      const cmdline = await Bun.file(`/proc/${pid}/cmdline`)
        .text()
        .catch(() => "");
      expect(cmdline).not.toContain("--no-sandbox");
      if (cmdline.includes("--type=renderer")) renderers.push(await sandboxState(pid));
    }
    expect(renderers.length).toBeGreaterThan(0);
    for (const r of renderers) {
      // A nested PID namespace (the namespace sandbox) and Chromium's own seccomp-bpf filters
      // stacked on the container's.
      expect(r.nspid).toBeGreaterThan(1);
      expect(r.filters).toBeGreaterThan(own.filters);
    }
  }, 60_000);
});
