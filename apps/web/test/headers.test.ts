import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CANONICAL_ORIGIN_RE } from "@quackui/shared";
import { embedPolicy, FRAME_ORIGIN_RE } from "../headers.ts";
import { createWebServer, longRouteTimeout } from "../server.ts";

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const APP = "11111111-1111-4111-8111-111111111111";
const BAD_APP = "22222222-2222-4222-8222-222222222222";
const SLOW_APP = "33333333-3333-4333-8333-333333333333";
const UNKNOWN_APP = "44444444-4444-4444-8444-444444444444";

let dir: string;
let empty: string;
let api: ReturnType<typeof Bun.serve>;
const servers: ReturnType<typeof createWebServer>[] = [];
const serve = (staticDir: string, apiUrl: string) => {
  const s = createWebServer({ staticDir, apiUrl, port: 0, hostname: "127.0.0.1" });
  servers.push(s);
  return `http://127.0.0.1:${s.port}`;
};
let base: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "web-headers-"));
  empty = mkdtempSync(join(tmpdir(), "web-empty-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), "<!doctype html>");
  writeFileSync(join(dir, "theme.js"), "1");
  writeFileSync(join(dir, "assets", "app.js"), "1");
  api = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/api/image")
        return new Response("png", {
          headers: {
            "content-security-policy": "default-src 'none'; sandbox",
            "x-content-type-options": "nosniff",
          },
        });
      if (pathname === "/api/policy")
        return new Response("x", { headers: { "referrer-policy": "no-referrer" } });
      if (pathname === "/api/down") return Response.json({ status: "down" }, { status: 503 });
      const frame = /^\/api\/embed\/apps\/([^/]+)\/frame$/.exec(pathname)?.[1];
      if (frame === APP)
        return Response.json({ origins: ["https://portal.example.com", "http://localhost:5173"] });
      if (frame === BAD_APP)
        return Response.json({
          origins: ["https://a.example; script-src *", "https://ok.example"],
        });
      if (frame === SLOW_APP) return new Promise<Response>(() => {});
      if (frame) return Response.json({ error: { code: "not_found" } }, { status: 404 });
      if (pathname === "/api/sso") {
        const headers = new Headers({ location: "https://idp.example/authorize" });
        headers.append("set-cookie", "a=1; HttpOnly");
        headers.append("set-cookie", "b=2; HttpOnly");
        return new Response(null, { status: 302, headers });
      }
      return Response.json({ ok: true });
    },
  });
  base = serve(dir, `http://127.0.0.1:${api.port}`);
});

afterAll(() => {
  for (const s of servers) s.stop(true);
  api.stop(true);
  rmSync(dir, { recursive: true, force: true });
  rmSync(empty, { recursive: true, force: true });
});

function expectDefaults(r: Response) {
  expect(r.headers.get("content-security-policy")).toBe(CSP);
  expect(r.headers.get("x-content-type-options")).toBe("nosniff");
  expect(r.headers.get("referrer-policy")).toBe("same-origin");
}

describe("security headers", () => {
  const cases: [string, string, number, RequestInit?][] = [
    ["the page", "/", 200],
    ["a HEAD request", "/", 200, { method: "HEAD" }],
    ["a client route", "/reports/123", 200],
    ["a built asset", "/assets/app.js", 200],
    ["the theme script", "/theme.js", 200],
    ["health", "/healthz", 200],
    ["a missing asset", "/assets/none.js", 404],
    ["a refused method", "/", 405, { method: "POST" }],
    ["an uncaught error", "/%00", 500],
    ["an API response", "/api/x", 200],
    ["an API error", "/api/down", 503],
  ];
  for (const [name, path, status, init] of cases)
    test(`are sent with ${name}`, async () => {
      const r = await fetch(`${base}${path}`, init);
      expect(r.status).toBe(status);
      expectDefaults(r);
    });

  test("are sent when the API is down and when the UI isn't built", async () => {
    const broken = serve(empty, "http://127.0.0.1:1");
    const bad = await fetch(`${broken}/api/x`);
    expect(bad.status).toBe(502);
    expectDefaults(bad);
    const unbuilt = await fetch(`${broken}/`);
    expect(unbuilt.status).toBe(503);
    expectDefaults(unbuilt);
  });

  test("leave an API redirect and its cookies alone", async () => {
    const r = await fetch(`${base}/api/sso`, { redirect: "manual" });
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("https://idp.example/authorize");
    expect(r.headers.getSetCookie()).toEqual(["a=1; HttpOnly", "b=2; HttpOnly"]);
    expectDefaults(r);
  });

  test("keep the API's own policy and add the frame ban beside it", async () => {
    const r = await fetch(`${base}/api/image`);
    expect(r.headers.get("content-security-policy")).toBe(
      "default-src 'none'; sandbox, frame-ancestors 'none'",
    );
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("referrer-policy")).toBe("same-origin");
    const p = await fetch(`${base}/api/policy`);
    expect(p.headers.get("referrer-policy")).toBe("no-referrer");
    expect(p.headers.get("content-security-policy")).toBe(CSP);
  });
});

describe("embed pages", () => {
  const frameAncestors = (r: Response) =>
    (r.headers.get("content-security-policy") ?? "")
      .split(";")
      .map((d) => d.trim())
      .filter((d) => d.startsWith("frame-ancestors"));

  test("an app's page is framable by its origins only, and never stored", async () => {
    const r = await fetch(`${base}/embed/${APP}`);
    expect(r.status).toBe(200);
    expect(frameAncestors(r)).toEqual([
      "frame-ancestors https://portal.example.com http://localhost:5173",
    ]);
    expect(r.headers.get("content-security-policy")).toBe(
      CSP.replace(
        "frame-ancestors 'none'",
        "frame-ancestors https://portal.example.com http://localhost:5173",
      ),
    );
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await r.text()).toBe("<!doctype html>");
    const upper = await fetch(`${base}/embed/${APP.toUpperCase()}/`);
    expect(frameAncestors(upper)[0]).toContain("https://portal.example.com");
  });

  test("an unknown app, a slow API or a broken one keeps framing denied", async () => {
    for (const url of [
      `${base}/embed/${UNKNOWN_APP}`,
      `${base}/embed/${SLOW_APP}`,
      `${serve(dir, "http://127.0.0.1:1")}/embed/${APP}`,
    ]) {
      const r = await fetch(url);
      expect(r.status).toBe(200);
      expect(frameAncestors(r)).toEqual(["frame-ancestors 'none'"]);
    }
  }, 10_000);

  test("stored origins can't add directives", async () => {
    const r = await fetch(`${base}/embed/${BAD_APP}`);
    expect(frameAncestors(r)).toEqual(["frame-ancestors https://ok.example"]);
    expect(r.headers.get("content-security-policy")).not.toContain("script-src *");
    expect(embedPolicy(["'self'", "*", "https://x.example/path"])).toEndWith(
      "frame-ancestors 'none'",
    );
  });

  test("other pages, a malformed app id and the share page stay unframable", async () => {
    for (const path of ["/reports", "/share", `/embed/${APP}/x`, "/embed/not-an-id", "/embed"])
      expectDefaults(await fetch(`${base}${path}`));
  });

  test("the web image's origin pattern is the shared one", () => {
    expect(FRAME_ORIGIN_RE.source).toBe(CANONICAL_ORIGIN_RE.source);
  });

  test("embedded views get the long-route timeout", () => {
    expect(longRouteTimeout("POST", "/api/embed/view", { exportTimeoutS: 300 })).toBe(310_000);
    expect(longRouteTimeout("GET", "/api/embed/view", { exportTimeoutS: 300 })).toBeNull();
  });

  test("MCP tool calls get the query-batch timeout", () => {
    expect(longRouteTimeout("POST", "/api/mcp", { queryBatchTimeoutS: 120 })).toBe(130_000);
    expect(longRouteTimeout("GET", "/api/mcp", { queryBatchTimeoutS: 120 })).toBeNull();
    expect(longRouteTimeout("POST", "/api/mcp/x", { queryBatchTimeoutS: 120 })).toBeNull();
  });
});

describe("the app under the policy", () => {
  const source = (path: string) => readFileSync(join(import.meta.dir, "..", path), "utf8");

  test("index.html has no inline script and loads the theme script before the app", () => {
    const tags = source("index.html").match(/<script[^>]*>[^<]*/g) ?? [];
    expect(tags).toEqual([
      '<script src="/theme.js">',
      '<script type="module" src="/src/main.tsx">',
    ]);
    expect(source("public/theme.js")).toContain("quackui.theme");
  });

  test("zod is configured by the first import of both entry points and never calls Function", async () => {
    const firstImport = (path: string) => source(path).match(/^import .*?"([^"]+)"/m)?.[1];
    expect(firstImport("src/main.tsx")).toBe("./lib/zod-csp");
    expect(firstImport("src/render/main.tsx")).toBe("../lib/zod-csp");
    // A fresh process: zod remembers its probe.
    const script = `
      let calls = 0;
      const F = globalThis.Function;
      globalThis.Function = new Proxy(F, {
        construct(t, a) { calls++; return Reflect.construct(t, a); },
      });
      if (process.env.CONFIGURE) await import("./src/lib/zod-csp.ts");
      const { z } = await import("zod");
      z.object({ a: z.string() }).parse({ a: "b" });
      console.log(calls);`;
    const run = async (env: Record<string, string>) => {
      const p = Bun.spawn([process.execPath, "-e", script], {
        cwd: join(import.meta.dir, ".."),
        env: { ...process.env, ...env },
        stdout: "pipe",
      });
      return Number((await new Response(p.stdout).text()).trim());
    };
    expect(await run({ CONFIGURE: "" })).toBeGreaterThan(0);
    expect(await run({ CONFIGURE: "1" })).toBe(0);
  });
});
