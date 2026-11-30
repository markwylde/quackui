import { OidcLinkRequestSchema, type SsoErrorCode } from "@quackui/shared";
import type { SQL } from "bun";
import { databaseTime, mappedClaims } from "../access/attributes.ts";
import { recordAudit, recordAuditQuietly } from "../audit/record.ts";
import { type Ctx, errors, type Handler, HttpError } from "../http.ts";
import { log } from "../log.ts";
import { describe, isUnreachable, type OidcService } from "./oidc.ts";
import { dummyVerify, verifyPassword } from "./password.ts";
import {
  hashToken,
  loadSession,
  readSessionToken,
  sessionCookie,
  sessionPolicy,
} from "./session.ts";
import { completeSignIn, type FlowRow, SsoRefusal } from "./sso.ts";
import type { UserRow } from "./users-repo.ts";

/**
 * The pending sign-in's state. On HTTPS it is a `__Host-` cookie, so a sibling subdomain can't
 * plant one for this host; that prefix requires `Path=/`.
 */
export const STATE_COOKIE = "quackui_oidc";
const stateCookieName = (secure: boolean) => (secure ? `__Host-${STATE_COOKIE}` : STATE_COOKIE);
const stateCookiePath = (secure: boolean) => (secure ? "/" : "/api/auth/oidc");
export const FLOW_TTL_MINUTES = 10;
export const START_LIMIT = 30;
export const START_WINDOW_MINUTES = 15;
const HOME = "/home";

/** A same-origin app path, or File › Home. */
export function safeReturnPath(next: string | null): string {
  if (!next || next.length > 2048) return HOME;
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return HOME;
  // Control characters and backslashes can turn a path into another origin in some browsers.
  for (const ch of next) {
    const c = ch.charCodeAt(0);
    if (c < 0x20 || c === 0x7f || ch === "\\") return HOME;
  }
  if (next.startsWith("/login") || next.startsWith("/api/")) return HOME;
  try {
    const u = new URL(next, "http://quackui.invalid");
    if (u.origin !== "http://quackui.invalid") return HOME;
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return HOME;
  }
}

function stateCookie(state: string, secure: boolean) {
  const parts = [
    `${stateCookieName(secure)}=${state}`,
    `Path=${stateCookiePath(secure)}`,
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${FLOW_TTL_MINUTES * 60}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

const clearStateCookie = (secure: boolean) =>
  `${stateCookieName(secure)}=; Path=${stateCookiePath(secure)}; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;

function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=") || null;
  }
  return null;
}

const redirectTo = (href: string) =>
  new Response(null, { status: 302, headers: { location: href, "cache-control": "no-store" } });

/** Redirect to an app path on the public origin. */
const redirect = (ctx: Ctx, path: string) => redirectTo(`${ctx.publicOrigin}${path}`);

/** Record a start for the IP unless it is over the shared limit (D3); a refused one is not counted. */
async function startAllowed(sql: SQL, ip: string): Promise<boolean> {
  const key = `oidc-start:${ip}`;
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
    const [{ n }] = await tx`
      SELECT count(*)::int AS n FROM login_attempts
      WHERE key = ${key}
        AND attempted_at > now() - make_interval(mins => ${START_WINDOW_MINUTES})`;
    if (n >= START_LIMIT) return false;
    await tx`INSERT INTO login_attempts (key) VALUES (${key})`;
    return true;
  });
}

async function requireStartAllowed(sql: SQL, ip: string) {
  if (!(await startAllowed(sql, ip))) {
    throw errors.tooMany("Too many single sign-on attempts. Try again later.");
  }
}

async function beginFlow(
  ctx: Ctx,
  oidc: OidcService,
  returnTo: string,
  link: { userId: string; sessionId: string } | null,
  limitChecked = false,
): Promise<URL> {
  const { sql } = ctx.deps;
  if (!limitChecked) await requireStartAllowed(sql, ctx.ip);
  const flow = await oidc.start();
  await sql`
    INSERT INTO oidc_flows (state_hash, nonce, code_verifier, return_to, link_user_id,
                            link_session_id, expires_at)
    VALUES (${hashToken(flow.state)}, ${flow.nonce}, ${flow.codeVerifier}, ${returnTo},
            ${link?.userId ?? null}, ${link?.sessionId ?? null},
            now() + make_interval(mins => ${FLOW_TTL_MINUTES}))`;
  ctx.headers.append("set-cookie", stateCookie(flow.state, ctx.secureCookies));
  return flow.url;
}

/** A signed-in browser (e.g. an expired link flow) is told on Account, not the login page. */
async function hasLiveSession(ctx: Ctx): Promise<boolean> {
  const token = readSessionToken(ctx.req);
  if (!token) return false;
  return (
    (await loadSession(ctx.deps.sql, token, new Date(), sessionPolicy(ctx.deps.config))) !== null
  );
}

/** Records a refused sign-in or link whose pending flow was real; the refusal stands regardless. */
const refused = (
  ctx: Ctx,
  flow: FlowRow,
  code: SsoErrorCode,
  claims: { subject: string; email: string | null } | null,
  reason?: string,
) =>
  recordAuditQuietly(async () => {
    const { sql } = ctx.deps;
    // The account is the one the flow or the identity is bound to. An email the provider claims
    // proves nothing, so it never picks an account; it is kept as what was claimed.
    const [account]: { id: string; email: string }[] = await sql`
      SELECT id, email::text AS email FROM users WHERE id = ${
        flow.link_user_id
          ? flow.link_user_id
          : sql`(SELECT user_id FROM user_identities
                 WHERE issuer = ${ctx.deps.config.oidc?.issuer ?? ""}
                   AND subject = ${claims?.subject ?? ""})`
      }`;
    await recordAudit(
      sql,
      { kind: "anonymous" },
      {
        action: flow.link_user_id ? "auth.sso_link" : "auth.sign_in",
        outcome: "failure",
        target: { type: "user", id: account?.id ?? null, name: account?.email ?? claims?.email },
        details: {
          method: "sso",
          reason: code,
          ...(reason && { detail: reason }),
          ...(claims?.email && { email: claims.email }),
        },
      },
      ctx.ip,
    );
  });

export function ssoRoutes(handler: Handler) {
  const fail = (ctx: Ctx, code: SsoErrorCode, link: boolean) =>
    redirect(ctx, link ? `/account?sso=${code}` : `/login?error=${code}`);

  return {
    "/api/auth/options": {
      GET: handler({ access: "public" }, async (ctx) => {
        const { config } = ctx.deps;
        return {
          password: config.passwordLogin,
          sso: config.oidc ? { label: config.oidc.label } : null,
          passwordReset: await ctx.deps.passwordResets.available(),
        };
      }),
    },

    "/api/auth/oidc/start": {
      GET: handler({ access: "public" }, async (ctx) => {
        const oidc = ctx.deps.oidc;
        if (!oidc) throw errors.notFound();
        const next = safeReturnPath(new URL(ctx.req.url).searchParams.get("next"));
        try {
          const url = await beginFlow(ctx, oidc, next, null);
          return redirectTo(url.href);
        } catch (err) {
          if (isUnreachable(err)) return fail(ctx, "unavailable", false);
          throw err;
        }
      }),
    },

    "/api/auth/oidc/link": {
      POST: handler({ access: "viewer", body: OidcLinkRequestSchema }, async (ctx, body) => {
        const oidc = ctx.deps.oidc;
        if (!oidc) throw errors.notFound();
        const me = ctx.user;
        if (!me?.sessionId) throw errors.unauthorized();
        // Counted before the password check, so wrong passwords are limited too.
        await requireStartAllowed(ctx.deps.sql, ctx.ip);
        const [row]: UserRow[] = await ctx.deps.sql`SELECT * FROM users WHERE id = ${me.id}`;
        const ok = row?.password_hash
          ? await verifyPassword(body.currentPassword, row.password_hash)
          : await dummyVerify(body.currentPassword);
        if (!ok) throw errors.badRequest("Current password is incorrect");
        try {
          const url = await beginFlow(
            ctx,
            oidc,
            "/account",
            {
              userId: me.id,
              sessionId: me.sessionId,
            },
            true,
          );
          return { url: url.href };
        } catch (err) {
          if (isUnreachable(err)) {
            throw new HttpError(
              503,
              "sso_unavailable",
              "Single sign-on is unavailable right now. Try again later.",
            );
          }
          throw err;
        }
      }),
    },

    "/api/auth/oidc/callback": {
      GET: handler({ access: "public" }, async (ctx) => {
        const { sql, config } = ctx.deps;
        const oidc = ctx.deps.oidc;
        ctx.headers.append("set-cookie", clearStateCookie(ctx.secureCookies));
        if (!oidc || !config.oidc) return fail(ctx, "failed", false);
        const url = new URL(ctx.req.url);
        const state = url.searchParams.get("state");
        const cookieState = readCookie(ctx.req, stateCookieName(ctx.secureCookies));
        if (!state || !cookieState || state !== cookieState) {
          log.warn("oidc callback state mismatch");
          return fail(ctx, "failed", await hasLiveSession(ctx));
        }
        // Single use: the row goes before the code is exchanged.
        const [flow]: FlowRow[] = await sql`
          DELETE FROM oidc_flows WHERE state_hash = ${hashToken(state)} AND expires_at > now()
          RETURNING *`;
        if (!flow) {
          log.warn("oidc callback with unknown or expired state");
          return fail(ctx, "failed", await hasLiveSession(ctx));
        }
        const isLink = flow.link_user_id !== null;
        // Before the claims are read, so a newer change of them is recognised.
        const claimsAt = await databaseTime(sql);
        const attributeClaims = await mappedClaims(sql);
        let claims: Awaited<ReturnType<OidcService["complete"]>>;
        try {
          claims = await oidc.complete(
            url.search,
            { state, nonce: flow.nonce, codeVerifier: flow.code_verifier },
            attributeClaims,
          );
        } catch (err) {
          log.warn("oidc callback rejected", { err: describe(err) });
          await refused(ctx, flow, isUnreachable(err) ? "unavailable" : "failed", null);
          return fail(ctx, isUnreachable(err) ? "unavailable" : "failed", isLink);
        }

        const token = readSessionToken(ctx.req);
        const incomingSessionId = token ? hashToken(token) : null;
        let linkSessionValid = false;
        if (isLink && token) {
          const live = await loadSession(sql, token, new Date(), sessionPolicy(config));
          linkSessionValid =
            live !== null &&
            !live.mustChangePassword &&
            live.sessionId === flow.link_session_id &&
            live.id === flow.link_user_id;
        }
        try {
          const result = await completeSignIn(sql, {
            settings: config.oidc,
            claims,
            claimsAt,
            flow,
            incomingSessionId,
            linkSessionValid,
            meta: { userAgent: ctx.req.headers.get("user-agent"), ip: ctx.ip },
          });
          log.info("oidc sign-in", {
            userId: result.userId,
            created: result.created,
            linked: result.linked,
          });
          ctx.headers.append("set-cookie", sessionCookie(result.token, ctx.secureCookies));
          return redirect(ctx, isLink ? "/account?sso=linked" : flow.return_to);
        } catch (err) {
          if (err instanceof SsoRefusal) {
            log.warn("oidc sign-in refused", { code: err.code, reason: err.reason });
            await refused(ctx, flow, err.code, claims, err.reason);
            return fail(ctx, err.code, isLink);
          }
          throw err;
        }
      }),
    },
  };
}
