import {
  CreateUserRequestSchema,
  DeleteUserRequestSchema,
  ResetPasswordRequestSchema,
  UpdateUserRequestSchema,
} from "@quackui/shared";
import { changesOf } from "../audit/record.ts";
import { hashPassword } from "../auth/password.ts";
import { purgeEndedSessions, sessionPolicy } from "../auth/session.ts";
import { toUser, type UserRow, withSsoLinks } from "../auth/users-repo.ts";
import { LOCKS } from "../db.ts";
import { type Ctx, errors, type Handler, json } from "../http.ts";
import { requireOtherAdmin } from "./admin-guard.ts";
import { deleteUser, deletionSummary } from "./delete.ts";

/** Users with their link to the configured SSO issuer. */
async function dto(ctx: Ctx, rows: UserRow[]) {
  const issuer = ctx.deps.config.oidc?.issuer ?? null;
  return (await withSsoLinks(ctx.deps.sql, rows, issuer)).map(toUser);
}
const one = async (ctx: Ctx, row: UserRow) => (await dto(ctx, [row]))[0];

function isUniqueViolation(err: unknown): boolean {
  const e = err as { errno?: string; code?: string };
  return e?.errno === "23505" || e?.code === "23505";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function userId(params: Record<string, string>): string {
  const id = params.id ?? "";
  if (!UUID_RE.test(id)) throw errors.notFound("User not found");
  return id;
}

export function userRoutes(handler: Handler) {
  return {
    "/api/users": {
      GET: handler({ access: "admin" }, async (ctx) => {
        const rows: UserRow[] = await ctx.deps.sql`SELECT * FROM users ORDER BY created_at, email`;
        return { users: await dto(ctx, rows) };
      }),
      POST: handler({ access: "admin", body: CreateUserRequestSchema }, async (ctx, body) => {
        const hash = await hashPassword(body.password);
        try {
          const row = await ctx.deps.sql.begin(async (tx) => {
            const [u]: UserRow[] = await tx`
              INSERT INTO users (email, display_name, role, password_hash, must_change_password)
              VALUES (${body.email}, ${body.displayName}, ${body.role}, ${hash}, true) RETURNING *`;
            const created = u as UserRow;
            await ctx.audit(tx, {
              action: "user.create",
              target: { type: "user", id: created.id, name: created.email },
              details: { role: created.role, displayName: created.display_name },
            });
            return created;
          });
          return json({ user: await one(ctx, row) }, { status: 201 });
        } catch (err) {
          if (isUniqueViolation(err))
            throw errors.conflict("A user with that email already exists");
          throw err;
        }
      }),
    },

    "/api/users/:id": {
      PATCH: handler({ access: "admin", body: UpdateUserRequestSchema }, async (ctx, body) => {
        const id = userId(ctx.params);
        const row = await ctx.deps.sql.begin(async (tx) => {
          // Serialise every change that could remove an admin, so concurrent demotions cannot
          // both pass the "another active admin exists" check.
          await tx`SELECT pg_advisory_xact_lock(${LOCKS.adminGuard})`;
          const [cur]: UserRow[] = await tx`SELECT * FROM users WHERE id = ${id} FOR UPDATE`;
          if (!cur) throw errors.notFound("User not found");

          const nextRole = body.role ?? cur.role;
          const nextDisabled = body.disabled ?? cur.disabled_at !== null;
          const wasActiveAdmin = cur.role === "admin" && cur.disabled_at === null;
          const staysActiveAdmin = nextRole === "admin" && !nextDisabled;
          if (wasActiveAdmin && !staysActiveAdmin)
            await requireOtherAdmin(tx, ctx.deps.config.passwordLogin, cur);
          const disabling = nextDisabled && cur.disabled_at === null;
          const [u]: UserRow[] = await tx`
            UPDATE users SET
              role = ${nextRole},
              disabled_at = ${nextDisabled ? (cur.disabled_at ?? new Date()) : null},
              auth_epoch = auth_epoch + ${disabling ? 1 : 0},
              updated_at = now()
            WHERE id = ${id} RETURNING *`;
          let tokensRevoked = 0;
          if (disabling) {
            await tx`DELETE FROM sessions WHERE user_id = ${id}`;
            const gone = await tx`DELETE FROM api_tokens WHERE user_id = ${id} RETURNING 1`;
            tokensRevoked = gone.length;
          }
          // A demotion can end password sessions (admins-only password sign-in); delete them so
          // a later promotion doesn't revive them.
          else if (nextRole !== cur.role) {
            await purgeEndedSessions(tx, sessionPolicy(ctx.deps.config), id);
            // Nor may a reset link sent under the old role come back.
            await tx`DELETE FROM password_resets WHERE user_id = ${id}`;
          }
          const changes = changesOf(
            { role: cur.role, disabled: cur.disabled_at !== null },
            { role: nextRole, disabled: nextDisabled },
          );
          if (changes)
            await ctx.audit(tx, {
              action: "user.update",
              target: { type: "user", id, name: cur.email },
              details: { changes, ...(tokensRevoked && { tokensRevoked }) },
            });
          return u as UserRow;
        });
        return { user: await one(ctx, row) };
      }),
      DELETE: handler({ access: "admin", body: DeleteUserRequestSchema }, async (ctx, body) => {
        await deleteUser(ctx, userId(ctx.params), body);
      }),
    },

    "/api/users/:id/deletion": {
      GET: handler({ access: "admin" }, async (ctx) => {
        const id = userId(ctx.params);
        return deletionSummary(ctx.deps.sql, id);
      }),
    },

    "/api/users/:id/password": {
      POST: handler({ access: "admin", body: ResetPasswordRequestSchema }, async (ctx, body) => {
        const id = userId(ctx.params);
        const hash = await hashPassword(body.password);
        const row = await ctx.deps.sql.begin(async (tx) => {
          const [u]: UserRow[] = await tx`
            UPDATE users SET password_hash = ${hash}, must_change_password = true,
                   auth_epoch = auth_epoch + 1, updated_at = now()
            WHERE id = ${id} RETURNING *`;
          if (!u) throw errors.notFound("User not found");
          await tx`DELETE FROM sessions WHERE user_id = ${id}`;
          const tokens = await tx`DELETE FROM api_tokens WHERE user_id = ${id} RETURNING 1`;
          await ctx.audit(tx, {
            action: "user.password_reset",
            target: { type: "user", id, name: u.email },
            details: tokens.length ? { tokensRevoked: tokens.length } : {},
          });
          return u;
        });
        return { user: await one(ctx, row) };
      }),
    },
  };
}
