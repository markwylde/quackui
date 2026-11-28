import { ChangePasswordRequestSchema, LoginRequestSchema } from "@quackui/shared";
import { errors, type Handler } from "../http.ts";
import { dummyVerify, hashPassword, verifyPassword } from "./password.ts";
import { beginAttempt, forgiveAttempt } from "./ratelimit.ts";
import { clearSessionCookie, createSession, deleteSession, sessionCookie } from "./session.ts";
import { toUser, type UserRow } from "./users-repo.ts";

const INVALID = "Invalid email or password";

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
        if (!user) {
          await dummyVerify(body.password);
          throw errors.unauthorized(INVALID);
        }
        // auth_epoch as read before verification: if a reset/disable commits meanwhile, the
        // session created below carries a stale epoch and is rejected on first use.
        const ok = await verifyPassword(body.password, user.password_hash);
        if (!ok || user.disabled_at) throw errors.unauthorized(INVALID);

        await forgiveAttempt(sql, attempt);
        const token = await createSession(sql, user.id, user.auth_epoch, {
          userAgent: ctx.req.headers.get("user-agent"),
          ip: ctx.ip,
        });
        ctx.headers.append("set-cookie", sessionCookie(token, ctx.secureCookies));
        return { user: toUser(user) };
      }),
    },

    "/api/auth/logout": {
      POST: handler({ access: "optional" }, async (ctx) => {
        if (ctx.user) await deleteSession(ctx.deps.sql, ctx.user.sessionId);
        ctx.headers.append("set-cookie", clearSessionCookie(ctx.secureCookies));
        return undefined;
      }),
    },

    "/api/auth/me": {
      GET: handler({ access: "optional" }, async (ctx) => {
        if (!ctx.user) throw errors.unauthorized();
        const { sessionId: _s, ...user } = ctx.user;
        return { user };
      }),
    },

    "/api/auth/password": {
      POST: handler({ access: "viewer", body: ChangePasswordRequestSchema }, async (ctx, body) => {
        const { sql } = ctx.deps;
        const me = ctx.user;
        if (!me) throw errors.unauthorized();
        // Verify and update under the user's row lock so a concurrent admin reset/disable (or a
        // second change) is serialised: whichever commits second sees the other's new epoch.
        const updated = await sql.begin(async (tx) => {
          const [row]: UserRow[] = await tx`
            SELECT * FROM users WHERE id = ${me.id} AND disabled_at IS NULL FOR UPDATE`;
          const [session] = row
            ? await tx`SELECT 1 FROM sessions WHERE id = ${me.sessionId} AND auth_epoch = ${row.auth_epoch}`
            : [];
          if (!row || !session) throw errors.unauthorized();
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
          return u;
        });
        return { user: toUser(updated) };
      }),
    },
  };
}
