import { afterAll, beforeAll, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";

// Runs the real dev proxy from vite.config.ts against an echo upstream.
let upstream: ReturnType<typeof Bun.serve>;
let vite: ViteDevServer;
let base: string;

beforeAll(async () => {
  upstream = Bun.serve({
    port: 0,
    fetch: (req) => Response.json(Object.fromEntries(req.headers)),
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
