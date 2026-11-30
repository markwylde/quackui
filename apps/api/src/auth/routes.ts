import {
  ChangePasswordRequestSchema,
  ForgotPasswordRequestSchema,
  LoginRequestSchema,
  ResetByLinkRequestSchema,
} from "@quackui/shared";
import { recordAudit, recordAuditQuietly } from "../audit/record.ts";
import { errors, type Handler } from "../http.ts";
import { dummyVerify, hashPassword, verifyPassword } from "./password.ts";
import { beginAttempt, beginResetRequest, forgiveAttempt } from "./ratelimit.ts";
import {
  clearSessionCookie,
  createSession,
  deleteSession,
  hashToken,
  readSessionToken,
  sessionCookie,
} from "./session.ts";
import { toUser, type UserRow, withSsoLinks } from "./users-repo.ts";

const INVALID = "Invalid email or password";

/** Anyone may call these, so little is read before anything is checked. */
const RESET_BODY_BYTES = 8 * 1024;

export function authRoutes(handler: Handler) {
  return {
    "/api/auth/login": {
      POST: handler({ access: "public", body: LoginRequestSchema }, async (ctx, body) => {
        const { sql } = ctx.deps;
        const email = body.email.trim().toLowerCase();
        const attempt = await beginAttempt(sql, email, ctx.ip);
        if (attempt.limited)
          throw errors.tooMany("Too many failed sign-in attempts. Try again later.");

        const rows: UserRow[] = await sql`SELECT * FROM users WHERE email = ${email}`;
        const user = rows[0];
        // Exactly one argon2 verification on every path (unknown, passwordless, refused by policy),
        // so timing does not reveal which accounts exist, have passwords or are admins.
        // auth_epoch as read before verification: if a reset/disable commits meanwhile, the
        // session created below carries a stale epoch and is rejected on first use.
        const ok = user?.password_hash
          ? await verifyPassword(body.password, user.password_hash)
          : await dummyVerify(body.password);
        const allowed = ctx.deps.config.passwordLogin !== "admins" || user?.role === "admin";
        if (!user || !ok || user.disabled_at || !allowed) {
          // The same insert whatever the reason; the answer stands even if it fails.
          const reason = !user
            ? "unknown_email"
            : !ok
              ? "wrong_password"
              : user.disabled_at
                ? "disabled"
                : "password_not_allowed";
          await recordAuditQuietly(() =>
            recordAudit(
              sql,
              { kind: "anonymous" },
              {
                action: "auth.sign_in",
                outcome: "failure",
                target: { type: "user", id: user?.id ?? null, name: email },
                details: { method: "password", reason },
              },
              ctx.ip,
            ),
          );
          throw errors.unauthorized(INVALID);
        }

        await forgiveAttempt(sql, attempt);
        const previous = readSessionToken(ctx.req);
        const token = await sql.begin(async (tx) => {
          const t = await createSession(tx, user.id, user.auth_epoch, {
            userAgent: ctx.req.headers.get("user-agent"),
            ip: ctx.ip,
          });
          // Signing in replaces any session this browser held.
          if (previous) await deleteSession(tx, hashToken(previous));
          await recordAudit(
            tx,
            { kind: "user", id: user.id, name: user.display_name, email: user.email },
            {
              action: "auth.sign_in",
              target: { type: "user", id: user.id, name: user.email },
              details: { method: "password" },
            },
            ctx.ip,
          );
          return t;
        });
        ctx.headers.append("set-cookie", sessionCookie(token, ctx.secureCookies));
        const [linked] = await withSsoLinks(sql, [user], ctx.deps.config.oidc?.issuer ?? null);
        return { user: toUser(linked ?? user) };
      }),
    },

    "/api/auth/forgot-password": {
      POST: handler(
        { access: "public", body: ForgotPasswordRequestSchema, maxBodyBytes: RESET_BODY_BYTES },
        async (ctx, body) => {
          const { sql, passwordResets } = ctx.deps;
          if (!(await passwordResets.available()))
            throw errors.notFound("Password reset isn't available");
          const attempt = await beginResetRequest(sql, body.email, ctx.ip);
          if (attempt.limited) throw errors.tooMany("Too many reset requests. Try again later.");
          try {
            await passwordResets.request({ email: body.email, ip: ctx.ip });
          } catch (err) {
            await forgiveAttempt(sql, attempt);
            throw err;
          }
        },
      ),
    },

    "/api/auth/reset-password": {
      POST: handler(
        { access: "public", body: ResetByLinkRequestSchema, maxBodyBytes: RESET_BODY_BYTES },
        async (ctx, body) => {
          await ctx.deps.passwordResets.reset(body, ctx.ip);
        },
      ),
    },

    "/api/auth/logout": {
      POST: handler({ access: "optional", allowPasswordChangePending: true }, async (ctx) => {
        const me = ctx.user;
        const sessionId = me?.sessionId;
        if (me && sessionId)
          await ctx.deps.sql.begin(async (tx) => {
            if (!(await deleteSession(tx, sessionId))) return;
            await ctx.audit(tx, {
              action: "auth.sign_out",
              target: { type: "user", id: me.id, name: me.email },
            });
          });
        ctx.headers.append("set-cookie", clearSessionCookie(ctx.secureCookies));
        return undefined;
      }),
    },

    "/api/auth/me": {
      GET: handler({ access: "optional", allowPasswordChangePending: true }, async (ctx) => {
        if (!ctx.user) throw errors.unauthorized();
        const { sessionId: _s, ...user } = ctx.user;
        return { user };
      }),
    },

    "/api/auth/password": {
      POST: handler(
        { access: "viewer", allowPasswordChangePending: true, body: ChangePasswordRequestSchema },
        async (ctx, body) => {
          const { sql } = ctx.deps;
          const me = ctx.user;
          if (!me?.sessionId) throw errors.unauthorized();
          // Verify and update under the user's row lock so a concurrent admin reset/disable (or a
          // second change) is serialised: whichever commits second sees the other's new epoch.
          const updated = await sql.begin(async (tx) => {
            const [row]: UserRow[] = await tx`
            SELECT * FROM users WHERE id = ${me.id} AND disabled_at IS NULL FOR UPDATE`;
            const [session] = row
              ? await tx`SELECT 1 FROM sessions WHERE id = ${me.sessionId} AND auth_epoch = ${row.auth_epoch}`
              : [];
            if (!row || !session) throw errors.unauthorized();
            if (!row.password_hash) {
              throw errors.badRequest(
                "This account signs in with single sign-on and has no password to change",
              );
            }
            if (!(await verifyPassword(body.currentPassword, row.password_hash))) {
              throw errors.badRequest("Current password is incorrect");
            }
            const hash = await hashPassword(body.newPassword);
            const [u]: UserRow[] = await tx`
            UPDATE users SET password_hash = ${hash}, must_change_password = false,
                   auth_epoch = auth_epoch + 1, updated_at = now()
            WHERE id = ${me.id} RETURNING *`;
            if (!u) throw errors.unauthorized();
            // End every other session; keep this one alive on the new epoch.
            await tx`DELETE FROM sessions WHERE user_id = ${me.id} AND id <> ${me.sessionId}`;
            await tx`UPDATE sessions SET auth_epoch = ${u.auth_epoch} WHERE id = ${me.sessionId}`;
            // API tokens survive the owner's own change; ones an earlier reset ended stay ended.
            await tx`UPDATE api_tokens SET auth_epoch = ${u.auth_epoch}
                     WHERE user_id = ${me.id} AND auth_epoch = ${row.auth_epoch}`;
            await ctx.audit(tx, {
              action: "auth.password_change",
              target: { type: "user", id: me.id, name: me.email },
            });
            return u;
          });
          const [linked] = await withSsoLinks(sql, [updated], ctx.deps.config.oidc?.issuer ?? null);
          return { user: toUser(linked ?? updated) };
        },
      ),
    },
  };
}
