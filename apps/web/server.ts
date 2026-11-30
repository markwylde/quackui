/**
 * Production web server: serves the built SPA and proxies /api/* to the API service.
 * It is the only public entry point, so it sets the forwarding headers the API trusts
 * (overwriting anything the client sent). The client address comes from the connection, or from
 * X-Forwarded-For when a trusted proxy connected.
 */
import { normalize, resolve, sep } from "node:path";
import {
  FORWARDING_HEADERS,
  forwardingHeaders,
  parseTrustedProxies,
  resolveClientAddress,
  type TrustedProxies,
} from "./forwarded.ts";
import { withSecurityHeaders } from "./headers.ts";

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
  /** The API's export time limit (`QUACKUI_EXPORT_TIMEOUT_S`); export routes wait a little longer. */
  exportTimeoutS?: number;
  /** Reverse proxies whose X-Forwarded-For is believed (`QUACKUI_TRUSTED_PROXIES`). */
  trustedProxies?: TrustedProxies | null;
};

/** Extra time the proxy allows past the API's own limit, so the API answers with its error first. */
export const PROXY_TIMEOUT_MARGIN_S = 10;

const BATCH_ROUTE = /^\/api\/models\/[^/]+\/query\/batch\/?$/;
const EXPORT_ROUTE = /^\/api\/(?:(?:(?:reports|runs)\/[^/]+|audit)\/export|share\/view)\/?$/;

/**
 * How long the proxy waits for a long-running API route (batch queries, exports and share views), in ms, or
 * null for an ordinary request.
 */
export function longRouteTimeout(
  method: string,
  pathname: string,
  opts: Pick<WebServerOptions, "queryBatchTimeoutS" | "exportTimeoutS"> = {},
): number | null {
  if (method !== "POST") return null;
  if (BATCH_ROUTE.test(pathname))
    return ((opts.queryBatchTimeoutS ?? 120) + PROXY_TIMEOUT_MARGIN_S) * 1000;
  if (EXPORT_ROUTE.test(pathname))
    return ((opts.exportTimeoutS ?? 120) + PROXY_TIMEOUT_MARGIN_S) * 1000;
  return null;
}

/** A positive number of seconds from the environment, else the fallback. */
export function secondsFromEnv(value: string | undefined, fallback: number): number {
  const n = Number(value || fallback);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export const DEFAULT_MAX_UPLOAD_MB = 2048;

/** Request body limit for the public server: the upload limit plus room for the request itself. */
export function maxBodyFromEnv(env: Record<string, string | undefined> = process.env): number {
  const mb = Number(env.QUACKUI_MAX_UPLOAD_MB || DEFAULT_MAX_UPLOAD_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_MAX_UPLOAD_MB) * 1024 * 1024 + 1024 * 1024;
}

export function createWebServer(opts: WebServerOptions) {
  const staticRoot = resolve(opts.staticDir);
  const apiBase = opts.apiUrl.replace(/\/+$/, "");
  async function proxy(req: Request, clientIp: string, long: number | null): Promise<Response> {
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
        ...(long !== null ? { signal: req.signal, timeout: long } : {}),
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

  async function respond(req: Request, server: Bun.Server<undefined>): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      // Batch queries and exports can be quiet for longer than Bun's 10 s idle timeout.
      const long = longRouteTimeout(req.method, url.pathname, opts);
      if (long !== null) server.timeout(req, 0);
      const client = resolveClientAddress(
        server.requestIP(req)?.address ?? "unknown",
        req.headers.get("x-forwarded-for"),
        opts.trustedProxies ?? null,
      );
      return proxy(req, client, long);
    }
    if (url.pathname === "/healthz") return new Response("ok");
    if (req.method !== "GET" && req.method !== "HEAD")
      return new Response("Method Not Allowed", { status: 405 });
    const file = await serveStatic(url.pathname);
    if (file) return file;
    // Missing build assets are real 404s; everything else is a client-side route.
    if (url.pathname.startsWith("/assets/")) return new Response("Not Found", { status: 404 });
    return index();
  }

  return Bun.serve({
    port: opts.port ?? 8080,
    hostname: opts.hostname,
    maxRequestBodySize: opts.maxRequestBodySize ?? maxBodyFromEnv({}),
    async fetch(req, server) {
      return withSecurityHeaders(await respond(req, server));
    },
    error(e) {
      console.error(e);
      return withSecurityHeaders(new Response("Internal Server Error", { status: 500 }));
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
    exportTimeoutS: secondsFromEnv(process.env.QUACKUI_EXPORT_TIMEOUT_S, 120),
    trustedProxies: parseTrustedProxies(process.env.QUACKUI_TRUSTED_PROXIES),
  });
  console.log(JSON.stringify({ msg: "web listening", port: server.port }));
}
