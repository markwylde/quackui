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
import { asEmbedPage, withSecurityHeaders } from "./headers.ts";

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
  /** The API's per-attempt AI provider limit (`QUACKUI_AI_TIMEOUT_S`); a question may take three. */
  aiTimeoutS?: number;
  /** Reverse proxies whose X-Forwarded-For is believed (`QUACKUI_TRUSTED_PROXIES`). */
  trustedProxies?: TrustedProxies | null;
};

/** Extra time the proxy allows past the API's own limit, so the API answers with its error first. */
export const PROXY_TIMEOUT_MARGIN_S = 10;

const BATCH_ROUTE = /^\/api\/models\/[^/]+\/query\/batch\/?$/;
const ASK_ROUTE = /^\/api\/models\/[^/]+\/ask\/?$/;
/** MCP tool calls run queries; they get the batch limit. */
const MCP_ROUTE = /^\/api\/mcp\/?$/;
/** Provider attempts per question (MAX_ASK_ATTEMPTS in @quackui/shared). */
export const ASK_ATTEMPTS = 3;
const EXPORT_ROUTE =
  /^\/api\/(?:(?:(?:reports|runs)\/[^/]+|audit)\/export|share\/view|embed\/view)\/?$/;
/** Definitions export, preview and import (models-reports-as-code), which run for long. */
const DEFINITIONS_ROUTE = /^\/api\/definitions\/(?:export|import(?:\/preview)?)\/?$/;
/** The API's idle timeout on the definitions routes, in seconds. */
export const DEFINITIONS_TIMEOUT_S = 255;
/** An embedding app's page: `/embed/<app id>`. */
const EMBED_PAGE =
  /^\/embed\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\/?$/;
/** How long an embed page waits for its app's origins before denying framing. */
export const EMBED_LOOKUP_TIMEOUT_MS = 2000;

/**
 * How long the proxy waits for a long-running API route (batch queries, MCP tool calls, exports,
 * share views, questions to the AI provider and definitions import), in ms, or
 * null for an ordinary request.
 */
export function longRouteTimeout(
  method: string,
  pathname: string,
  opts: Pick<WebServerOptions, "queryBatchTimeoutS" | "exportTimeoutS" | "aiTimeoutS"> = {},
): number | null {
  if (method !== "POST") return null;
  if (BATCH_ROUTE.test(pathname) || MCP_ROUTE.test(pathname))
    return ((opts.queryBatchTimeoutS ?? 120) + PROXY_TIMEOUT_MARGIN_S) * 1000;
  if (EXPORT_ROUTE.test(pathname))
    return ((opts.exportTimeoutS ?? 120) + PROXY_TIMEOUT_MARGIN_S) * 1000;
  if (ASK_ROUTE.test(pathname))
    return ((opts.aiTimeoutS ?? 60) * ASK_ATTEMPTS + PROXY_TIMEOUT_MARGIN_S) * 1000;
  if (DEFINITIONS_ROUTE.test(pathname))
    return (DEFINITIONS_TIMEOUT_S + PROXY_TIMEOUT_MARGIN_S) * 1000;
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

/** Encodings the build leaves beside a file (precompress.ts), best first. */
const ENCODED_COPIES = [
  { encoding: "br", extension: ".br" },
  { encoding: "gzip", extension: ".gz" },
] as const;

/**
 * Whether an `Accept-Encoding` header allows an encoding: named with a weight above 0, or covered
 * by `*`. Weights only rule encodings in or out; the server picks between those allowed.
 */
export function acceptsEncoding(header: string | null, encoding: string): boolean {
  if (!header) return false;
  let wildcard = false;
  for (const part of header.split(",")) {
    const [raw, ...params] = part.split(";").map((s) => s.trim().toLowerCase());
    // RFC 9110 §8.4.1.3: x-gzip is an alias of gzip.
    const name = raw === "x-gzip" ? "gzip" : raw;
    const weight = params.find((p) => /^q\s*=/.test(p));
    const allowed = weight === undefined || Number(weight.replace(/^q\s*=\s*/, "")) > 0;
    if (name === encoding) return allowed;
    if (name === "*") wildcard = allowed;
  }
  return wildcard;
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

  /**
   * A file of the built UI, or its Brotli or gzip copy when the request accepts one. A request
   * for a range gets the file itself: a range of a copy is not a range of the file.
   */
  async function sendFile(
    req: Request,
    path: string,
    headers: Record<string, string>,
  ): Promise<Response> {
    const file = Bun.file(path);
    const ranged = req.headers.has("range");
    const accept = req.headers.get("accept-encoding");
    let copies = false;
    for (const { encoding, extension } of ENCODED_COPIES) {
      const copy = Bun.file(path + extension);
      if (!(await copy.exists())) continue;
      copies = true;
      if (ranged || !acceptsEncoding(accept, encoding)) continue;
      return new Response(copy, {
        headers: {
          "content-type": file.type,
          ...headers,
          "content-encoding": encoding,
          vary: "Accept-Encoding",
        },
      });
    }
    return new Response(file, {
      headers: copies ? { ...headers, vary: "Accept-Encoding" } : headers,
    });
  }

  async function serveStatic(req: Request, pathname: string): Promise<Response | null> {
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return null;
    }
    const target = resolve(staticRoot, `.${normalize(`/${decoded}`)}`);
    if (target !== staticRoot && !target.startsWith(staticRoot + sep)) return null;
    if (!(await Bun.file(target).exists()) || target === staticRoot) return null;
    const immutable = pathname.startsWith("/assets/");
    return sendFile(req, target, {
      "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
    });
  }

  async function index(req: Request, cache = "no-cache"): Promise<Response> {
    const path = resolve(staticRoot, "index.html");
    if (!(await Bun.file(path).exists())) return new Response("UI not built", { status: 503 });
    return sendFile(req, path, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": cache,
    });
  }

  /** The origins that may frame an app's page, from the API; none when it can't say. */
  async function embedOrigins(appId: string): Promise<string[]> {
    try {
      const res = await fetch(`${apiBase}/api/embed/apps/${appId}/frame`, {
        signal: AbortSignal.timeout(EMBED_LOOKUP_TIMEOUT_MS),
      });
      if (!res.ok) return [];
      const body = (await res.json()) as { origins?: unknown };
      return Array.isArray(body.origins)
        ? body.origins.filter((o): o is string => typeof o === "string")
        : [];
    } catch {
      return [];
    }
  }

  /** An embed page: the app, framable by its own origins only, never stored by a cache. */
  async function embedPage(req: Request, appId: string): Promise<Response> {
    const res = await index(req, "no-store");
    if (!res.ok) return res;
    return asEmbedPage(res, await embedOrigins(appId.toLowerCase()));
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
    const embed = EMBED_PAGE.exec(url.pathname);
    if (embed?.[1]) return embedPage(req, embed[1]);
    const file = await serveStatic(req, url.pathname);
    if (file) return file;
    // Missing build assets are real 404s; everything else is a client-side route.
    if (url.pathname.startsWith("/assets/")) return new Response("Not Found", { status: 404 });
    return index(req);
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
    aiTimeoutS: secondsFromEnv(process.env.QUACKUI_AI_TIMEOUT_S, 60),
    trustedProxies: parseTrustedProxies(process.env.QUACKUI_TRUSTED_PROXIES),
  });
  console.log(JSON.stringify({ msg: "web listening", port: server.port }));
}
