import type { SQL } from "bun";
import type { UserRow } from "../auth/users-repo.ts";
import { errors } from "../http.ts";

/**
 * Refuses (409) a change that would take `cur`, an active admin, away from the active admins when
 * no other would remain, or, with admins-only password sign-in, no other with a password. Call
 * under `LOCKS.adminGuard`, so concurrent changes can't both pass.
 */
export async function requireOtherAdmin(
  tx: SQL,
  passwordLogin: string,
  cur: Pick<UserRow, "id" | "password_hash">,
): Promise<void> {
  const [{ n }] = await tx`SELECT count(*)::int AS n FROM users
                           WHERE role = 'admin' AND disabled_at IS NULL AND id <> ${cur.id}`;
  if (n === 0) throw errors.conflict("QuackUI needs at least one active admin");
  // With admins-only password sign-in, keep an admin who can sign in when SSO is down.
  if (passwordLogin === "admins" && cur.password_hash !== null) {
    const [{ p }] = await tx`SELECT count(*)::int AS p FROM users
      WHERE role = 'admin' AND disabled_at IS NULL AND password_hash IS NOT NULL
        AND id <> ${cur.id}`;
    if (p === 0) {
      throw errors.conflict(
        "QuackUI needs an active admin with a password while password sign-in is for admins only",
      );
    }
  }
}
