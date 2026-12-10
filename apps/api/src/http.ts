import {
  PASSWORD_CHANGE_REQUIRED,
  type Role,
  scopeAllows,
  type TokenScope,
  type User,
} from "@quackui/shared";
import type { Server, SQL } from "bun";
import type { z } from "zod";
import type { AskService } from "./ask/service.ts";
import { type AuditFn, recordAudit } from "./audit/record.ts";
import type { OidcService } from "./auth/oidc.ts";
import type { PasswordResetService } from "./auth/password-reset.ts";
import { readApiToken, type TokenAuth } from "./auth/tokens.ts";
import type { Config } from "./config.ts";
import type { DestinationService } from "./delivery/destinations.ts";
import type { DeliveryService } from "./delivery/service.ts";
import type { ExportService } from "./export/service.ts";
import { log } from "./log.ts";
import type { QueryService } from "./query/service.ts";
import type { ScheduleService } from "./runs/schedules.ts";
import type { RunService } from "./runs/service.ts";
import type { SourcesService } from "./sources/service.ts";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    /** Headers to send with the error response. */
    readonly headers?: Record<string, string>,
  ) {
    super(message);
  }
}

export const errors = {
  badRequest: (msg: string, details?: unknown) => new HttpError(400, "bad_request", msg, details),
  unauthorized: (msg = "Not signed in") => new HttpError(401, "unauthorized", msg),
  forbidden: (msg = "Forbidden") => new HttpError(403, "forbidden", msg),
  passwordChangeRequired: () =>
    new HttpError(403, PASSWORD_CHANGE_REQUIRED, "Change your password to continue"),
  notFound: (msg = "Not found") => new HttpError(404, "not_found", msg),
  conflict: (msg: string) => new HttpError(409, "conflict", msg),
  tooMany: (msg: string) => new HttpError(429, "rate_limited", msg),
  tooLarge: (msg: string) => new HttpError(413, "too_large", msg),
};

/** A 401 that tells the client to send a bearer token. */
function bearerChallenge(msg = "Invalid or expired API token"): HttpError {
  return new HttpError(401, "unauthorized", msg, undefined, { "www-authenticate": "Bearer" });
}

export function json(body: unknown, init: { status?: number } = {}): Response {
  return jsonText(JSON.stringify(body), init);
}

export function jsonText(body: string, init: { status?: number } = {}): Response {
  return new Response(body, {
    status: init.status ?? 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export function errorResponse(err: HttpError): Response {
  const res = json(
    {
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
    },
    { status: err.status },
  );
  for (const [k, v] of Object.entries(err.headers ?? {})) res.headers.set(k, v);
  return res;
}

/** The authenticated user; `sessionId` is null when an API token authenticated the request. */
export type SessionUser = User & { sessionId: string | null };

export type SampleState = {
  status: "disabled" | "pending" | "generating" | "ready" | "failed";
  error?: string;
};

export type AppDeps = {
  sql: SQL;
  config: Config;
  samples: () => SampleState;
  sources: SourcesService;
  queries: QueryService;
  runs: RunService;
  schedules: ScheduleService;
  exports: ExportService;
  destinations: DestinationService;
  deliveries: DeliveryService;
  passwordResets: PasswordResetService;
  /** Single sign-on, when configured. */
  oidc?: OidcService | null;
  /** Ask your data; built from `config.ai` when left out. */
  ask?: AskService;
};

export type Ctx = {
  req: Request;
  deps: AppDeps;
  params: Record<string, string>;
  ip: string;
  publicOrigin: string;
  secureCookies: boolean;
  user: SessionUser | null;
  /** The scopes of the API token used; null for a session or an unlimited token. */
  tokenScopes: TokenScope[] | null;
  /** The API token used; null for a session. */
  apiToken: { id: string; name: string } | null;
  /** Headers to attach to the response (e.g. Set-Cookie). */
  headers: Headers;
  /** Records an audit entry as the caller, in the transaction of the change it describes. */
  audit: AuditFn;
};

const ROLE_RANK: Record<Role, number> = { viewer: 0, editor: 1, admin: 2 };

export function hasRole(user: { role: Role }, min: Role): boolean {
  return ROLE_RANK[user.role] >= ROLE_RANK[min];
}

/**
 * The public origin browsers use. QUACKUI_PUBLIC_URL wins; otherwise the scheme/host the web proxy
 * received (X-Forwarded-Proto/Host); otherwise the request URL (direct access, e.g. tests).
 */
export function resolvePublicOrigin(req: Request, config: Pick<Config, "publicUrl">): string {
  if (config.publicUrl) return config.publicUrl;
  const proto = req.headers.get("x-forwarded-proto");
  const host = req.headers.get("x-forwarded-host");
  if (proto && host) return `${proto.split(",")[0]?.trim()}://${host.split(",")[0]?.trim()}`;
  return new URL(req.url).origin;
}

/**
 * Client IP. The API is only reachable through QuackUI's web proxy, which overwrites
 * X-Forwarded-For with the one client address it resolved, so the header is trusted as a single value.
 */
export function resolveClientIp(
  req: Request,
  server: Pick<Server<unknown>, "requestIP"> | null,
): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0]?.trim() || "unknown";
  return server?.requestIP(req)?.address ?? "unknown";
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function checkOrigin(req: Request, publicOrigin: string): void {
  if (!MUTATING.has(req.method)) return;
  const origin = req.headers.get("origin");
  if (!origin || origin === "null" || origin !== publicOrigin) {
    throw errors.forbidden("Cross-origin request rejected");
  }
}

type Access = "public" | "optional" | Role;

type HandlerOpts<B extends z.ZodType | undefined> = {
  access: Access;
  /** Serve a session that must change its password; every other route that reads the session refuses it. */
  allowPasswordChangePending?: boolean;
  /**
   * API tokens only (the MCP endpoint): no token is 401 with `WWW-Authenticate: Bearer` whatever
   * cookie came, and a token request from a foreign `Origin` is 403.
   */
  tokenOnly?: boolean;
  body?: B;
  /** Read a missing or empty body as `{}` (for endpoints whose body was added later). */
  allowEmptyBody?: boolean;
  maxBodyBytes?: number;
  idleTimeout?: number;
};

type Body<B> = B extends z.ZodType ? z.infer<B> : undefined;

/** One scope, any one of several, or "any": no scope needed. */
export type RouteScope = TokenScope | readonly TokenScope[] | "any";

export type RouteHandler = {
  (req: Request & { params?: Record<string, string> }, server: Server<unknown>): Promise<Response>;
  access?: Access;
  /**
   * The scope an API token needs here, from the table in auth/token-scopes.ts.
   * Without it the route is for sessions only, so a new route is closed to tokens.
   */
  tokenScope?: RouteScope;
};

export type SessionResolver = (ctx: Ctx) => Promise<SessionUser | null>;
export type TokenResolver = (ctx: Ctx, token: string) => Promise<TokenAuth | null>;

async function readJsonBody(req: Request, maxBytes?: number): Promise<unknown> {
  if (maxBytes === undefined) return req.json();
  return JSON.parse(await readBodyText(req, maxBytes));
}

/** The request body as text, refused with 413 once it passes `maxBytes`. */
export async function readBodyText(req: Request, maxBytes: number): Promise<string> {
  const tooLarge = () => errors.tooLarge(`Request body exceeds ${maxBytes} bytes`);
  if (Number(req.headers.get("content-length")) > maxBytes) throw tooLarge();
  if (!req.body) return "";
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  const text: string[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        void reader.cancel().catch(() => {});
        throw tooLarge();
      }
      text.push(decoder.decode(value, { stream: true }));
    }
    text.push(decoder.decode());
    return text.join("");
  } finally {
    reader.releaseLock();
  }
}

export function makeHandler(
  deps: AppDeps,
  sessionResolver: SessionResolver,
  tokenResolver: TokenResolver,
) {
  return function handler<B extends z.ZodType | undefined = undefined>(
    opts: HandlerOpts<B>,
    fn: (ctx: Ctx, body: Body<B>) => Promise<Response | unknown>,
  ): RouteHandler {
    const route: RouteHandler = async (req, server) => {
      const started = performance.now();
      const publicOrigin = resolvePublicOrigin(req, deps.config);
      const ctx: Ctx = {
        req,
        deps,
        params: req.params ?? {},
        ip: resolveClientIp(req, server),
        publicOrigin,
        secureCookies: publicOrigin.startsWith("https:"),
        user: null,
        tokenScopes: null,
        apiToken: null,
        headers: new Headers(),
        audit: (tx, entry) => {
          const u = ctx.user;
          return recordAudit(
            tx,
            u
              ? { kind: "user", id: u.id, name: u.displayName, email: u.email }
              : { kind: "anonymous" },
            // Which of the person's tokens acted, if one did.
            ctx.apiToken
              ? { ...entry, details: { ...entry.details, apiToken: ctx.apiToken } }
              : entry,
            ctx.ip,
          );
        },
      };
      let res: Response;
      try {
        // A token replaces the cookie altogether. Browsers don't send one by themselves, so it
        // needs no origin check; public routes ignore it.
        const token = opts.access === "public" ? null : readApiToken(req);
        if (opts.tokenOnly && token === null)
          throw bearerChallenge("This endpoint needs an API token");
        if (token !== null) {
          const auth = await tokenResolver(ctx, token);
          if (!auth)
            throw opts.tokenOnly
              ? bearerChallenge()
              : errors.unauthorized("Invalid or expired API token");
          // A foreign page can't send a token by itself, but refuse its requests all the same.
          const origin = req.headers.get("origin");
          if (opts.tokenOnly && origin !== null && origin !== publicOrigin)
            throw errors.forbidden("Cross-origin request rejected");
          if (!route.tokenScope) throw errors.forbidden("API tokens can't be used here");
          if (route.tokenScope !== "any") {
            const accepted = [route.tokenScope].flat();
            if (!accepted.some((s) => scopeAllows(auth.scopes, s)))
              throw errors.forbidden(`This API token needs the ${accepted.join(" or ")} scope`);
          }
          ctx.user = auth.user;
          ctx.tokenScopes = auth.scopes;
          ctx.apiToken = auth.token;
        } else checkOrigin(req, publicOrigin);
        if (opts.access !== "public") {
          if (token === null) ctx.user = await sessionResolver(ctx);
          if (ctx.user?.mustChangePassword && !opts.allowPasswordChangePending) {
            throw errors.passwordChangeRequired();
          }
          if (opts.access !== "optional") {
            if (!ctx.user) throw errors.unauthorized();
            if (!hasRole(ctx.user, opts.access)) throw errors.forbidden("Insufficient role");
          }
        }
        let body = undefined as Body<B>;
        if (opts.body) {
          let raw: unknown;
          try {
            if (opts.allowEmptyBody) {
              const text = await req.text();
              raw = text.trim() ? JSON.parse(text) : {};
            } else raw = await readJsonBody(req, opts.maxBodyBytes);
          } catch (error) {
            if (error instanceof HttpError) throw error;
            throw errors.badRequest("Request body must be JSON");
          }
          const parsed = opts.body.safeParse(raw);
          if (!parsed.success) {
            const msg = parsed.error.issues.map((i) => i.message).join("; ");
            throw errors.badRequest(msg, parsed.error.issues);
          }
          body = parsed.data as Body<B>;
        }
        if (opts.idleTimeout !== undefined) server.timeout(req, opts.idleTimeout);
        const out = await fn(ctx, body);
        res =
          out instanceof Response
            ? out
            : out === undefined
              ? new Response(null, { status: 204 })
              : json(out);
      } catch (err) {
        if (err instanceof HttpError) res = errorResponse(err);
        else {
          log.error("unhandled error", {
            path: new URL(req.url).pathname,
            err: String(err),
            stack: (err as Error)?.stack,
          });
          res = errorResponse(new HttpError(500, "internal", "Internal server error"));
        }
      }
      ctx.headers.forEach((v, k) => {
        res.headers.append(k, v);
      });
      log.debug("request", {
        method: req.method,
        path: new URL(req.url).pathname,
        status: res.status,
        ms: Math.round(performance.now() - started),
      });
      return res;
    };
    route.access = opts.access;
    return route;
  };
}

export type Handler = ReturnType<typeof makeHandler>;
