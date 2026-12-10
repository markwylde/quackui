import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { parseTrustedProxies } from "../forwarded.ts";
import { precompressDir } from "../precompress.ts";
import {
  acceptsEncoding,
  createWebServer,
  longRouteTimeout,
  maxBodyFromEnv,
  secondsFromEnv,
} from "../server.ts";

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

  test("the page's icons and manifest exist and are served as their own types", async () => {
    const publicDir = join(import.meta.dir, "../public");
    const html = await Bun.file(join(import.meta.dir, "../index.html")).text();
    const manifest = await Bun.file(join(publicDir, "manifest.webmanifest")).json();
    const links = [
      ...html.matchAll(/<link rel="(?:icon|apple-touch-icon|manifest)" href="([^"]+)"/g),
    ];
    const paths = [
      ...links.map((m) => m[1] as string),
      ...manifest.icons.map((i: { src: string }) => i.src),
    ];
    expect(paths).toContain("/manifest.webmanifest");
    const server = createWebServer({
      apiUrl: base,
      staticDir: publicDir,
      port: 0,
      hostname: "127.0.0.1",
    });
    try {
      for (const path of paths) {
        const r = await fetch(`http://127.0.0.1:${server.port}${path}`);
        expect(r.status).toBe(200);
        expect(r.headers.get("content-type")).toMatch(
          path.endsWith(".webmanifest") ? /manifest\+json/ : /^image\//,
        );
      }
    } finally {
      server.stop(true);
    }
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

  test("believes X-Forwarded-For only from a trusted proxy", async () => {
    const seen = async (trusted: string) => {
      const server = createWebServer({
        apiUrl: `http://127.0.0.1:${api.port}`,
        staticDir: dir,
        port: 0,
        hostname: "127.0.0.1",
        trustedProxies: parseTrustedProxies(trusted),
      });
      try {
        await fetch(`http://127.0.0.1:${server.port}/api/x`, {
          headers: {
            "x-forwarded-for": "6.6.6.6, 203.0.113.7",
            "x-forwarded-proto": "https",
            "x-forwarded-host": "evil.example",
            "x-real-ip": "6.6.6.6",
          },
        });
        const h = lastApiRequest?.headers ?? {};
        expect(h["x-forwarded-proto"]).toBe("http");
        expect(h["x-forwarded-host"]).toBe(`127.0.0.1:${server.port}`);
        expect(h["x-real-ip"]).toBeUndefined();
        return h["x-forwarded-for"];
      } finally {
        server.stop(true);
      }
    };
    expect(await seen("127.0.0.1")).toBe("203.0.113.7");
    expect(await seen("10.0.0.0/8")).toBe("127.0.0.1");
    expect(await seen("")).toBe("127.0.0.1");
  });

  test("the server does not start with an invalid trusted proxy", async () => {
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, "..", "server.ts")], {
      env: { ...process.env, PORT: "0", STATIC_DIR: dir, QUACKUI_TRUSTED_PROXIES: "proxy.local" },
      stdout: "ignore",
      stderr: "pipe",
      timeout: 4_000, // a server that does start must not outlive the test
    });
    const [code, err] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    expect(code).not.toBe(0);
    expect(err).toContain('QUACKUI_TRUSTED_PROXIES: "proxy.local"');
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

  test("definitions routes get the API's definitions time limit plus a margin", () => {
    for (const path of [
      "/api/definitions/export",
      "/api/definitions/import/preview",
      "/api/definitions/import",
    ])
      expect(longRouteTimeout("POST", path)).toBe(265_000);
    expect(longRouteTimeout("POST", "/api/definitions/other")).toBeNull();
  });

  test("export routes get the export time limit plus a margin", () => {
    const opts = { queryBatchTimeoutS: 30, exportTimeoutS: 300 };
    expect(longRouteTimeout("POST", "/api/reports/r1/export", opts)).toBe(310_000);
    expect(longRouteTimeout("POST", "/api/runs/r1/export/", opts)).toBe(310_000);
    expect(longRouteTimeout("POST", "/api/audit/export", opts)).toBe(310_000);
    expect(longRouteTimeout("POST", "/api/share/view", opts)).toBe(310_000);
    expect(longRouteTimeout("GET", "/api/audit", opts)).toBeNull();
    expect(longRouteTimeout("POST", "/api/models/m1/query/batch", opts)).toBe(40_000);
    expect(longRouteTimeout("POST", "/api/reports/r1/export")).toBe(130_000);
    expect(longRouteTimeout("GET", "/api/reports/r1/export", opts)).toBeNull();
    expect(longRouteTimeout("POST", "/api/reports/r1/runs", opts)).toBeNull();
    expect(longRouteTimeout("POST", "/api/reports/r1/export/x", opts)).toBeNull();
    // Asking: three provider attempts and the margin.
    expect(longRouteTimeout("POST", "/api/models/m1/ask", { aiTimeoutS: 40 })).toBe(130_000);
    expect(longRouteTimeout("POST", "/api/models/m1/ask")).toBe(190_000);
    expect(longRouteTimeout("GET", "/api/ask")).toBeNull();
    expect(longRouteTimeout("POST", "/api/models/m1/ask/x")).toBeNull();
    expect(secondsFromEnv(undefined, 120)).toBe(120);
    expect(secondsFromEnv("45", 120)).toBe(45);
    expect(secondsFromEnv("nope", 120)).toBe(120);
  });

  test("an export quiet for longer than Bun's idle timeout still arrives with its headers", async () => {
    const slow = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      idleTimeout: 0,
      async fetch() {
        await Bun.sleep(11_000);
        return new Response("a,b\r\n", {
          headers: {
            "content-type": "text/csv",
            "content-disposition": "attachment; filename=\"t.csv\"; filename*=UTF-8''t.csv",
            "x-quackui-export-notices": "%5B%5D",
          },
        });
      },
    });
    const proxy = createWebServer({
      apiUrl: `http://127.0.0.1:${slow.port}`,
      staticDir: dir,
      port: 0,
      hostname: "127.0.0.1",
      exportTimeoutS: 30,
    });
    try {
      const r = await fetch(`http://127.0.0.1:${proxy.port}/api/reports/r1/export`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ format: "csv", blockId: "b1" }),
      });
      expect(r.status).toBe(200);
      expect(r.headers.get("content-disposition")).toContain("filename*=UTF-8''t.csv");
      expect(r.headers.get("x-quackui-export-notices")).toBe("%5B%5D");
      expect(await r.text()).toBe("a,b\r\n");
    } finally {
      proxy.stop(true);
      slow.stop(true);
    }
  }, 30_000);
});

describe("compressed static files", () => {
  const SCRIPT = `export const rows = [${'"duck", '.repeat(5000)}];\n`;
  const PAGE = `<!doctype html><div id=root></div>${"<!-- quack -->".repeat(200)}`;
  let root: string;
  let server: ReturnType<typeof createWebServer>;
  let origin: string;

  /** A request whose response body is left as the server sent it. */
  const get = (path: string, headers: Record<string, string> = {}, method = "GET") =>
    fetch(`${origin}${path}`, { method, headers, decompress: false } as RequestInit);
  const sizeOf = (name: string) => Bun.file(join(root, name)).size;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "web-compressed-"));
    mkdirSync(join(root, "assets"));
    writeFileSync(join(root, "index.html"), PAGE);
    writeFileSync(join(root, "assets", "app.js"), SCRIPT);
    writeFileSync(join(root, "assets", "gzip-only.js"), SCRIPT);
    writeFileSync(join(root, "assets", "tiny.js"), "console.log(1)");
    writeFileSync(join(root, "logo.png"), "p".repeat(5000));
    precompressDir(root);
    rmSync(join(root, "assets", "gzip-only.js.br"));
    server = createWebServer({
      apiUrl: "http://127.0.0.1:9",
      staticDir: root,
      port: 0,
      hostname: "127.0.0.1",
    });
    origin = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => {
    server.stop(true);
    rmSync(root, { recursive: true, force: true });
  });

  test("Brotli for a browser that accepts Brotli and gzip", async () => {
    const r = await get("/assets/app.js", { "accept-encoding": "gzip, br" });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-encoding")).toBe("br");
    expect(r.headers.get("content-type")).toContain("javascript");
    expect(r.headers.get("vary")).toBe("Accept-Encoding");
    expect(r.headers.get("content-length")).toBe(String(sizeOf("assets/app.js.br")));
    const body = Buffer.from(await r.arrayBuffer());
    expect(body.length).toBeLessThan(SCRIPT.length);
    expect(brotliDecompressSync(body).toString()).toBe(SCRIPT);
  });

  test("gzip for a client that accepts only gzip", async () => {
    const r = await get("/assets/app.js", { "accept-encoding": "gzip" });
    expect(r.headers.get("content-encoding")).toBe("gzip");
    expect(r.headers.get("content-type")).toContain("javascript");
    expect(r.headers.get("vary")).toBe("Accept-Encoding");
    expect(gunzipSync(Buffer.from(await r.arrayBuffer())).toString()).toBe(SCRIPT);
  });

  test("the original for a client that accepts no encoding, still with Vary", async () => {
    const none: Record<string, string>[] = [
      {},
      { "accept-encoding": "identity" },
      { "accept-encoding": "" },
    ];
    for (const headers of none) {
      const r = await get("/assets/app.js", headers);
      expect(r.status).toBe(200);
      expect(r.headers.get("content-encoding")).toBeNull();
      expect(r.headers.get("vary")).toBe("Accept-Encoding");
      expect(await r.text()).toBe(SCRIPT);
    }
  });

  test("weights rule encodings out, and the server prefers Brotli among the rest", async () => {
    const encodingFor = async (accept: string) =>
      (await get("/assets/app.js", { "accept-encoding": accept })).headers.get("content-encoding");
    expect(await encodingFor("br;q=0, gzip")).toBe("gzip");
    expect(await encodingFor("*")).toBe("br");
    expect(await encodingFor("gzip, *;q=0")).toBe("gzip");
    expect(await encodingFor("gzip;q=1, br;q=0.5")).toBe("br");
    expect(await encodingFor("GZIP ; Q=0.8 , deflate")).toBe("gzip");
    expect(await encodingFor("deflate, zstd")).toBeNull();
  });

  test("the original, with 200, when every encoding is refused", async () => {
    for (const accept of ["identity;q=0", "*;q=0", "br;q=0, gzip;q=0, identity;q=0"]) {
      const r = await get("/assets/app.js", { "accept-encoding": accept });
      expect(r.status).toBe(200);
      expect(r.headers.get("content-encoding")).toBeNull();
      expect(await r.text()).toBe(SCRIPT);
    }
  });

  test("gzip when only a gzip copy exists", async () => {
    const r = await get("/assets/gzip-only.js", { "accept-encoding": "gzip, br" });
    expect(r.headers.get("content-encoding")).toBe("gzip");
    expect(r.headers.get("vary")).toBe("Accept-Encoding");
    const brotliOnly = await get("/assets/gzip-only.js", { "accept-encoding": "br" });
    expect(brotliOnly.headers.get("content-encoding")).toBeNull();
    expect(brotliOnly.headers.get("vary")).toBe("Accept-Encoding");
    expect(await brotliOnly.text()).toBe(SCRIPT);
  });

  test("HEAD has the copy's headers and no body", async () => {
    const r = await get("/assets/app.js", { "accept-encoding": "br" }, "HEAD");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-encoding")).toBe("br");
    expect(r.headers.get("content-length")).toBe(String(sizeOf("assets/app.js.br")));
    expect((await r.arrayBuffer()).byteLength).toBe(0);
  });

  test("the page of a client-side route is encoded", async () => {
    for (const path of ["/", "/login", "/reports/123"]) {
      const r = await get(path, { "accept-encoding": "gzip, br" });
      expect(r.headers.get("content-encoding")).toBe("br");
      expect(r.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(r.headers.get("cache-control")).toBe("no-cache");
      expect(r.headers.get("vary")).toBe("Accept-Encoding");
      expect(brotliDecompressSync(Buffer.from(await r.arrayBuffer())).toString()).toBe(PAGE);
    }
  });

  test("files with no copy are sent as they are", async () => {
    for (const [path, type] of [
      ["/logo.png", "image/png"],
      ["/assets/tiny.js", "javascript"],
    ] as const) {
      const r = await get(path, { "accept-encoding": "gzip, br" });
      expect(r.status).toBe(200);
      expect(r.headers.get("content-encoding")).toBeNull();
      expect(r.headers.get("vary")).toBeNull();
      expect(r.headers.get("content-type")).toContain(type);
    }
  });

  test("a range request is answered from the original file", async () => {
    const plain = await get("/assets/app.js", { range: "bytes=0-9" });
    const r = await get("/assets/app.js", { range: "bytes=0-9", "accept-encoding": "gzip, br" });
    expect(r.status).toBe(plain.status);
    expect(r.headers.get("content-encoding")).toBeNull();
    expect(r.headers.get("vary")).toBe("Accept-Encoding");
    expect(await r.text()).toBe(await plain.text());
  });

  test("an encoded asset keeps its caching and the security headers", async () => {
    const r = await get("/assets/app.js", { "accept-encoding": "br" });
    expect(r.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(r.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("referrer-policy")).toBe("same-origin");
  });

  test("a browser decodes the response to the original", async () => {
    const r = await fetch(`${origin}/assets/app.js`, { headers: { "accept-encoding": "br" } });
    expect(await r.text()).toBe(SCRIPT);
  });

  test("acceptsEncoding reads names, weights and the wildcard", () => {
    expect(acceptsEncoding(null, "br")).toBe(false);
    expect(acceptsEncoding("", "br")).toBe(false);
    expect(acceptsEncoding("gzip, br", "br")).toBe(true);
    expect(acceptsEncoding("gzip", "br")).toBe(false);
    expect(acceptsEncoding("br;q=0", "br")).toBe(false);
    expect(acceptsEncoding("br;q=0.001", "br")).toBe(true);
    expect(acceptsEncoding("*", "gzip")).toBe(true);
    expect(acceptsEncoding("*, gzip;q=0", "gzip")).toBe(false);
    expect(acceptsEncoding("gzip;q=0, *", "gzip")).toBe(false);
    expect(acceptsEncoding("*;q=0, gzip", "gzip")).toBe(true);
    expect(acceptsEncoding("br;q=nonsense", "br")).toBe(false);
    expect(acceptsEncoding("x-gzip", "gzip")).toBe(true);
  });
});

test("the API's /metrics is never forwarded: the app answers, encoded traversals stay under /api", async () => {
  lastApiRequest = null;
  const page = await fetch(`${base}/metrics`);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("<div id=root>");
  expect(lastApiRequest).toBeNull();
  for (const path of ["/api/%2e%2e/metrics", "/api/..%2fmetrics", "/api/%2E%2E%2Fmetrics"]) {
    lastApiRequest = null;
    await fetch(`${base}${path}`);
    const forwarded = lastApiRequest as { url: string } | null;
    if (forwarded) {
      const { pathname } = new URL(forwarded.url);
      expect(pathname.startsWith("/api/")).toBe(true);
      expect(pathname).not.toBe("/metrics");
    }
  }
});
