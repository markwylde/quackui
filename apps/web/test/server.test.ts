import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWebServer, maxBodyFromEnv } from "../server.ts";

let dir: string;
let api: ReturnType<typeof Bun.serve>;
let web: ReturnType<typeof createWebServer>;
let base: string;
let lastApiRequest: {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
} | null = null;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "web-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), "<!doctype html><div id=root></div>");
  writeFileSync(join(dir, "assets", "app.js"), "console.log(1)");
  writeFileSync(join(dir, "..", "secret.txt"), "nope");
  api = Bun.serve({
    port: 0,
    async fetch(req) {
      lastApiRequest = {
        url: req.url,
        method: req.method,
        headers: Object.fromEntries(req.headers),
        body: await req.text(),
      };
      return new Response(JSON.stringify({ ok: true }), {
        status: 418,
        headers: {
          "content-type": "application/json",
          "set-cookie": "a=b; HttpOnly",
          "x-upstream": "yes",
        },
      });
    },
  });
  web = createWebServer({
    apiUrl: `http://127.0.0.1:${api.port}`,
    staticDir: dir,
    port: 0,
    hostname: "127.0.0.1",
  });
  base = `http://127.0.0.1:${web.port}`;
});

afterAll(() => {
  web.stop(true);
  api.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

describe("static serving", () => {
  test("serves files and index", async () => {
    const r = await fetch(`${base}/assets/app.js`);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("console.log(1)");
    expect(r.headers.get("cache-control")).toContain("immutable");
    const i = await fetch(`${base}/`);
    expect(await i.text()).toContain("root");
  });

  test("falls back to index.html for client routes", async () => {
    const r = await fetch(`${base}/reports/123`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/html");
    expect(await r.text()).toContain("root");
  });

  test("missing assets are 404", async () => {
    expect((await fetch(`${base}/assets/missing.js`)).status).toBe(404);
  });

  test("path traversal does not escape the static dir", async () => {
    const r = await fetch(`${base}/..%2fsecret.txt`);
    expect(await r.text()).not.toBe("nope");
  });

  test("health endpoint", async () => {
    expect(await (await fetch(`${base}/healthz`)).text()).toBe("ok");
  });
});

describe("api proxy", () => {
  test("passes status, headers and body through", async () => {
    const r = await fetch(`${base}/api/things?x=1`, {
      method: "POST",
      body: JSON.stringify({ hello: "world" }),
      headers: { "content-type": "application/json", origin: base, cookie: "quackui_session=abc" },
    });
    expect(r.status).toBe(418);
    expect(r.headers.get("x-upstream")).toBe("yes");
    expect(r.headers.get("set-cookie")).toBe("a=b; HttpOnly");
    expect(await r.json()).toEqual({ ok: true });
    expect(lastApiRequest?.method).toBe("POST");
    expect(
      new URL(lastApiRequest?.url ?? "").pathname + new URL(lastApiRequest?.url ?? "").search,
    ).toBe("/api/things?x=1");
    expect(lastApiRequest?.body).toBe(JSON.stringify({ hello: "world" }));
    expect(lastApiRequest?.headers.cookie).toBe("quackui_session=abc");
    expect(lastApiRequest?.headers.origin).toBe(base);
  });

  test("sets forwarding headers and replaces client-supplied ones", async () => {
    await fetch(`${base}/api/x`, {
      headers: {
        "x-forwarded-for": "6.6.6.6",
        "x-forwarded-proto": "https",
        "x-forwarded-host": "evil.example",
      },
    });
    const h = lastApiRequest?.headers ?? {};
    expect(h["x-forwarded-for"]).toBe("127.0.0.1");
    expect(h["x-forwarded-proto"]).toBe("http");
    expect(h["x-forwarded-host"]).toBe(`127.0.0.1:${web.port}`);
    expect(h.host).toBe(`127.0.0.1:${web.port}`);
  });

  test("returns 502 when the API is down", async () => {
    const dead = createWebServer({
      apiUrl: "http://127.0.0.1:1",
      staticDir: dir,
      port: 0,
      hostname: "127.0.0.1",
    });
    try {
      expect((await fetch(`http://127.0.0.1:${dead.port}/api/health`)).status).toBe(502);
    } finally {
      dead.stop(true);
    }
  });

  test("streams a 200 MB upload through to the API with the default limit", async () => {
    let received = 0;
    const sink = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      maxRequestBodySize: 1024 * 1024 * 1024,
      async fetch(req) {
        const reader = (req.body as ReadableStream<Uint8Array>).getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.byteLength;
        }
        return new Response("ok");
      },
    });
    const proxy = createWebServer({
      apiUrl: `http://127.0.0.1:${sink.port}`,
      staticDir: dir,
      port: 0,
      hostname: "127.0.0.1",
    });
    try {
      const size = 200 * 1024 * 1024;
      const chunk = new Uint8Array(1024 * 1024);
      const r = await fetch(`http://127.0.0.1:${proxy.port}/api/sources/upload?name=big.duckdb`, {
        method: "POST",
        body: new Blob(Array.from({ length: size / chunk.byteLength }, () => chunk)),
      });
      expect(r.status).toBe(200);
      expect(received).toBe(size);
    } finally {
      proxy.stop(true);
      sink.stop(true);
    }
  }, 60_000);

  test("the body limit follows QUACKUI_MAX_UPLOAD_MB", () => {
    expect(maxBodyFromEnv({})).toBe((2048 + 1) * 1024 * 1024);
    expect(maxBodyFromEnv({ QUACKUI_MAX_UPLOAD_MB: "10" })).toBe(11 * 1024 * 1024);
  });
});
