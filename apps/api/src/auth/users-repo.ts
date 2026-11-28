import type { Role, User } from "@quackui/shared";
import type { SQL } from "bun";

export type UserRow = {
  id: string;
  email: string;
  display_name: string;
  role: Role;
  password_hash: string | null;
  disabled_at: Date | null;
  must_change_password: boolean;
  auth_epoch: number;
  created_at: Date;
  /** Present when the query selected `ssoLinkedColumn`. */
  sso_linked?: boolean;
};

export function toUser(r: UserRow): User {
  return {
    id: r.id,
    email: r.email,
    displayName: r.display_name,
    role: r.role,
    disabled: r.disabled_at !== null,
    mustChangePassword: r.must_change_password,
    hasPassword: r.password_hash !== null,
    ssoLinked: r.sso_linked ?? false,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

/** Whether a user has an identity at the configured issuer (links at other issuers are ignored). */
export async function isSsoLinked(sql: SQL, userId: string, issuer: string | null) {
  if (!issuer) return false;
  const [row] = await sql`
    SELECT 1 FROM user_identities WHERE user_id = ${userId} AND issuer = ${issuer}`;
  return Boolean(row);
}

/** Add `sso_linked` to rows from `SELECT * FROM users` for the configured issuer. */
export async function withSsoLinks<R extends UserRow>(
  sql: SQL,
  rows: R[],
  issuer: string | null,
): Promise<R[]> {
  if (!issuer || rows.length === 0) return rows.map((r) => ({ ...r, sso_linked: false }));
  const linked: { user_id: string }[] = await sql`
    SELECT user_id FROM user_identities
    WHERE issuer = ${issuer} AND user_id IN ${sql(rows.map((r) => r.id))}`;
  const set = new Set(linked.map((l) => l.user_id));
  return rows.map((r) => ({ ...r, sso_linked: set.has(r.id) }));
}
