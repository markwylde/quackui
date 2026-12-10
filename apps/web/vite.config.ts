import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin, type ProxyOptions } from "vite";
import { FORWARDING_HEADERS, forwardingHeaders } from "./forwarded.ts";
import { precompressDir } from "./precompress.ts";

/** Extra time past the API's own limit, so the API answers with its error first (as server.ts). */
const MARGIN_S = 10;
const seconds = (value: string | undefined, fallback: number) => {
  const n = Number(value || fallback);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
export const EXPORT_PROXY_TIMEOUT_MS =
  (seconds(process.env.QUACKUI_EXPORT_TIMEOUT_S, 120) + MARGIN_S) * 1000;
/**
 * Export routes (`POST /api/reports/:id/export`, `POST /api/runs/:id/export`, `POST /api/audit/export`)
 * and the embedded view, which computes a whole report.
 */
export const EXPORT_PROXY_ROUTE = "^/api/(?:(?:(?:reports|runs)/[^/]+|audit)/export|embed/view)/?$";

/** Asking the AI provider (`POST /api/models/:id/ask`): up to three attempts (as server.ts). */
export const ASK_PROXY_TIMEOUT_MS =
  (seconds(process.env.QUACKUI_AI_TIMEOUT_S, 60) * 3 + MARGIN_S) * 1000;
export const ASK_PROXY_ROUTE = "^/api/models/[^/]+/ask/?$";

// Same contract as the production proxy (server.ts): Host preserved, client-sent forwarding
// headers dropped, X-Forwarded-* set from the connection Vite actually received.
const api = (extra: ProxyOptions = {}): ProxyOptions => ({
  target: process.env.API_URL ?? "http://localhost:3000",
  changeOrigin: false,
  xfwd: false,
  ...extra,
  configure(proxy) {
    proxy.on("proxyReq", (proxyReq, req) => {
      for (const h of FORWARDING_HEADERS) proxyReq.removeHeader(h);
      const proto = "encrypted" in req.socket && req.socket.encrypted ? "https" : "http";
      const fwd = forwardingHeaders(req.socket.remoteAddress ?? "", proto, req.headers.host ?? "");
      for (const [k, v] of Object.entries(fwd)) proxyReq.setHeader(k, v);
    });
  },
});

/** Writes Brotli and gzip copies of the built files, which server.ts sends to browsers that accept them. */
function precompress(): Plugin {
  let outDir: string | null = null;
  return {
    name: "quackui-precompress",
    apply: "build",
    configResolved(config) {
      // A build that writes nothing (`build.write: false`) leaves nothing to compress.
      outDir = config.build.write ? resolve(config.root, config.build.outDir) : null;
    },
    closeBundle() {
      if (outDir && existsSync(outDir)) precompressDir(outDir);
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), precompress()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    rollupOptions: {
      // The app, and the render-only page the PDF renderer loads (design D3).
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        render: fileURLToPath(new URL("./render.html", import.meta.url)),
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      // Exports can take minutes: wait as long as the API's export limit allows.
      [EXPORT_PROXY_ROUTE]: api({
        timeout: EXPORT_PROXY_TIMEOUT_MS,
        proxyTimeout: EXPORT_PROXY_TIMEOUT_MS,
      }),
      [ASK_PROXY_ROUTE]: api({ timeout: ASK_PROXY_TIMEOUT_MS, proxyTimeout: ASK_PROXY_TIMEOUT_MS }),
      "/api": api(),
    },
  },
});
