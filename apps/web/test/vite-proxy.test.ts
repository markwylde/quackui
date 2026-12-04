import { afterAll, beforeAll, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { createServer, type ProxyOptions, type ViteDevServer } from "vite";

// Runs the real dev proxy from vite.config.ts against an echo upstream.
let upstream: ReturnType<typeof Bun.serve>;
let vite: ViteDevServer;
let base: string;

beforeAll(async () => {
  upstream = Bun.serve({
    port: 0,
    fetch: (req) =>
      Response.json({ ...Object.fromEntries(req.headers), "x-path": new URL(req.url).pathname }),
  });
  process.env.API_URL = `http://127.0.0.1:${upstream.port}`;
  vite = await createServer({
    configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
    root: fileURLToPath(new URL("..", import.meta.url)),
    server: { port: 0, host: "127.0.0.1", strictPort: false },
    logLevel: "silent",
  });
  await vite.listen();
  const addr = vite.httpServer?.address();
  if (!addr || typeof addr === "string") throw new Error("no address");
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await vite?.close();
  upstream?.stop(true);
});

test("dev proxy overwrites client-supplied forwarding headers", async () => {
  const res = await fetch(`${base}/api/echo`, {
    headers: {
      "x-forwarded-for": "6.6.6.6",
      "x-forwarded-host": "evil.example",
      "x-forwarded-proto": "https",
      forwarded: "for=6.6.6.6;host=evil.example",
      "x-real-ip": "6.6.6.6",
    },
  });
  const seen = (await res.json()) as Record<string, string>;
  expect(seen["x-forwarded-for"]).toMatch(/^(::ffff:)?127\.0\.0\.1$/);
  expect(seen["x-forwarded-host"]).toBe(new URL(base).host);
  expect(seen["x-forwarded-proto"]).toBe("http");
  expect(seen.host).toBe(new URL(base).host);
  expect(seen.forwarded).toBeUndefined();
  expect(seen["x-real-ip"]).toBeUndefined();
});

test("export routes are proxied with the export time limit plus a margin", async () => {
  const res = await fetch(`${base}/api/reports/r1/export`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "6.6.6.6" },
    body: JSON.stringify({ format: "xlsx" }),
  });
  const seen = (await res.json()) as Record<string, string>;
  expect(seen["x-path"]).toBe("/api/reports/r1/export");
  expect(seen["x-forwarded-for"]).toMatch(/^(::ffff:)?127\.0\.0\.1$/);

  const { EXPORT_PROXY_ROUTE } = await import("../vite.config.ts");
  const proxy = vite.config.server.proxy as Record<string, ProxyOptions>;
  expect(proxy[EXPORT_PROXY_ROUTE]?.proxyTimeout).toBe(130_000);
  expect(new RegExp(EXPORT_PROXY_ROUTE).test("/api/runs/x/export")).toBe(true);
  expect(new RegExp(EXPORT_PROXY_ROUTE).test("/api/runs/x/results")).toBe(false);
  expect(new RegExp(EXPORT_PROXY_ROUTE).test("/api/embed/view")).toBe(true);
  expect(new RegExp(EXPORT_PROXY_ROUTE).test("/api/embed/apps")).toBe(false);
});
