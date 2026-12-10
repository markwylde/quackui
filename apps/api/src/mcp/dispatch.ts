import type { Server } from "bun";
import type { Ctx, RouteHandler } from "../http.ts";

export type RouteTable = Record<string, Record<string, RouteHandler>>;

/** A REST endpoint's answer: its JSON on success, its error otherwise. */
export type RouteOutcome =
  | { ok: true; value: unknown }
  | {
      ok: false;
      error: { code: string; message: string; problems?: unknown; retryAfter?: number };
    };

export type Dispatch = (
  ctx: Ctx,
  /** A route key as in TOKEN_ROUTES, e.g. "GET /api/runs/:id". */
  route: string,
  params?: Record<string, string>,
  opts?: { query?: Record<string, string | undefined>; body?: unknown },
) => Promise<RouteOutcome>;

/** Mirrored routes never ask the server for the client's address or a longer timeout. */
const NO_SERVER = {
  requestIP: () => null,
  timeout: () => {},
} as unknown as Server<unknown>;

/** Headers that say where the outer request came from, so the route resolves the same origin. */
const FORWARDED = ["x-forwarded-proto", "x-forwarded-host"];

/**
 * Calls a REST route in-process (mcp-server D3) with the caller's own token, so the route decides
 * authentication, scope, role, grants, row and column security exactly as for a REST client.
 */
export function makeDispatch(routes: () => RouteTable): Dispatch {
  return async (ctx, route, params = {}, opts = {}) => {
    const [method = "", pattern = ""] = route.split(" ");
    const handler = routes()[pattern]?.[method];
    if (!handler) throw new Error(`No such route: ${route}`);
    const url = new URL(
      pattern.replace(/:(\w+)/g, (_, k: string) => encodeURIComponent(params[k] ?? "")),
      ctx.req.url,
    );
    for (const [k, v] of Object.entries(opts.query ?? {}))
      if (v !== undefined && v !== "") url.searchParams.set(k, v);
    const headers = new Headers({ "x-forwarded-for": ctx.ip });
    const auth = ctx.req.headers.get("authorization");
    if (auth) headers.set("authorization", auth);
    for (const h of FORWARDED) {
      const v = ctx.req.headers.get(h);
      if (v) headers.set(h, v);
    }
    let body: string | undefined;
    if (opts.body !== undefined) {
      body = JSON.stringify(opts.body);
      headers.set("content-type", "application/json");
    }
    const req = Object.assign(
      new Request(url.href, { method, headers, body, signal: ctx.req.signal }),
      { params },
    );
    const res = await handler(req, NO_SERVER);
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // Every mirrored route answers JSON; anything else is reported by status below.
    }
    if (res.ok) return { ok: true, value: json };
    const err = (json as { error?: { code?: string; message?: string; details?: unknown } } | null)
      ?.error;
    const problems = (err?.details as { problems?: unknown } | undefined)?.problems;
    const retryAfter = Number(res.headers.get("retry-after")) || undefined;
    return {
      ok: false,
      error: {
        code: err?.code ?? "error",
        message: err?.message ?? `Request failed with status ${res.status}`,
        ...(problems !== undefined ? { problems } : {}),
        ...(retryAfter ? { retryAfter } : {}),
      },
    };
  };
}
