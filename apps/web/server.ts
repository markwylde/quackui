/**
 * Production web server: serves the built SPA and proxies /api/* to the API service.
 * It is the only public entry point, so it sets the forwarding headers the API trusts
 * (overwriting anything the client sent).
 */
import { normalize, resolve, sep } from "node:path";
import { FORWARDING_HEADERS, forwardingHeaders } from "./forwarded.ts";

const HOP_BY_HOP = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  ...FORWARDING_HEADERS,
];

export type WebServerOptions = {
  apiUrl: string;
  staticDir: string;
  port?: number;
  hostname?: string;
  /** Largest request body accepted (uploads); the API enforces the exact limit. */
  maxRequestBodySize?: number;
  queryBatchTimeoutS?: number;
};

export const DEFAULT_MAX_UPLOAD_MB = 2048;

/** Request body limit for the public server: the upload limit plus room for the request itself. */
export function maxBodyFromEnv(env: Record<string, string | undefined> = process.env): number {
  const mb = Number(env.QUACKUI_MAX_UPLOAD_MB || DEFAULT_MAX_UPLOAD_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_MAX_UPLOAD_MB) * 1024 * 1024 + 1024 * 1024;
}

export function createWebServer(opts: WebServerOptions) {
  const staticRoot = resolve(opts.staticDir);
  const apiBase = opts.apiUrl.replace(/\/+$/, "");
  const batchTimeout = ((opts.queryBatchTimeoutS ?? 120) + 10) * 1000;

  async function proxy(req: Request, clientIp: string, batch: boolean): Promise<Response> {
    const url = new URL(req.url);
    const headers = new Headers(req.headers);
    for (const h of HOP_BY_HOP) headers.delete(h);
    const host = req.headers.get("host") ?? url.host;
    headers.set("host", host);
    for (const [k, v] of Object.entries(
      forwardingHeaders(clientIp, url.protocol.replace(":", ""), host),
    ))
      headers.set(k, v);
    try {
      const upstream = await fetch(`${apiBase}${url.pathname}${url.search}`, {
        method: req.method,
        headers,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
        redirect: "manual",
        signal: req.signal,
        decompress: false,
        ...(batch ? { signal: req.signal, timeout: batchTimeout } : {}),
      });
      const out = new Headers(upstream.headers);
      for (const h of ["connection", "keep-alive", "transfer-encoding"]) out.delete(h);
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: out,
      });
    } catch {
      return Response.json(
        { error: { code: "bad_gateway", message: "API unavailable" } },
        { status: 502 },
      );
    }
  }

  async function serveStatic(pathname: string): Promise<Response | null> {
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return null;
    }
    const target = resolve(staticRoot, `.${normalize(`/${decoded}`)}`);
    if (target !== staticRoot && !target.startsWith(staticRoot + sep)) return null;
    const file = Bun.file(target);
    if (!(await file.exists()) || target === staticRoot) return null;
    const immutable = pathname.startsWith("/assets/");
    return new Response(file, {
      headers: { "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache" },
    });
  }

  async function index(): Promise<Response> {
    const file = Bun.file(resolve(staticRoot, "index.html"));
    if (!(await file.exists())) return new Response("UI not built", { status: 503 });
    return new Response(file, {
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" },
    });
  }

  return Bun.serve({
    port: opts.port ?? 8080,
    hostname: opts.hostname,
    maxRequestBodySize: opts.maxRequestBodySize ?? maxBodyFromEnv({}),
    async fetch(req, server) {
      const url = new URL(req.url);
      if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
        const batch =
          req.method === "POST" && /^\/api\/models\/[^/]+\/query\/batch\/?$/.test(url.pathname);
        if (batch) server.timeout(req, 0);
        return proxy(req, server.requestIP(req)?.address ?? "unknown", batch);
      }
      if (url.pathname === "/healthz") return new Response("ok");
      if (req.method !== "GET" && req.method !== "HEAD")
        return new Response("Method Not Allowed", { status: 405 });
      const file = await serveStatic(url.pathname);
      if (file) return file;
      // Missing build assets are real 404s; everything else is a client-side route.
      if (url.pathname.startsWith("/assets/")) return new Response("Not Found", { status: 404 });
      return index();
    },
  });
}

if (import.meta.main) {
  const server = createWebServer({
    apiUrl: process.env.API_URL ?? "http://api:3000",
    staticDir: process.env.STATIC_DIR ?? "./dist",
    port: Number(process.env.PORT ?? 8080),
    maxRequestBodySize: maxBodyFromEnv(),
    queryBatchTimeoutS: Number(process.env.QUACKUI_QUERY_BATCH_TIMEOUT_S || 120),
  });
  console.log(JSON.stringify({ msg: "web listening", port: server.port }));
}
