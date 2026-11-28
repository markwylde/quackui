import { log } from "./log.ts";
import { ChromiumRenderer } from "./render.ts";
import { createHandler } from "./server.ts";
import { DEFAULT_TOKEN_FILE } from "./token.ts";

function positive(name: string, fallback: number): number {
  const raw = process.env[name];
  const n = raw ? Number(raw) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const port = positive("PORT", 3100);
const renderer = new ChromiumRenderer({
  executablePath: process.env.QUACKUI_CHROMIUM_PATH ?? "/usr/bin/chromium",
  distDir: process.env.QUACKUI_RENDERER_DIST ?? "/app/dist",
  concurrency: Math.floor(positive("QUACKUI_RENDERER_CONCURRENCY", 2)),
});

const server = Bun.serve({
  port,
  hostname: "0.0.0.0",
  // Rendering sends nothing until the PDF is ready; Bun would otherwise drop the request at 10 s.
  idleTimeout: 0,
  // Bodies are limited (and answered with JSON) in the handler; this is only a hard ceiling.
  maxRequestBodySize: (positive("QUACKUI_RENDERER_MAX_MB", 64) + 1) * 1024 * 1024,
  fetch: createHandler({
    renderer,
    token: {
      env: process.env.QUACKUI_RENDERER_TOKEN,
      file: process.env.QUACKUI_RENDERER_TOKEN_FILE || DEFAULT_TOKEN_FILE,
    },
    maxBodyBytes: positive("QUACKUI_RENDERER_MAX_MB", 64) * 1024 * 1024,
    maxTimeoutMs: positive("QUACKUI_EXPORT_TIMEOUT_S", 120) * 1000,
  }),
});

const notReady = renderer.notReadyReason();
log(notReady ? "warn" : "info", "renderer listening", { port: server.port, notReady });

const stop = async () => {
  server.stop(true);
  await renderer.close().catch(() => {});
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
