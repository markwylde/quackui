import {
  type ApiToken,
  type CreateTokenRequest,
  MAX_TOKENS_PER_USER,
  TOKEN_PREFIX,
  type TokenScope,
} from "@quackui/shared";
import type { SQL } from "bun";
import type { AuditFn } from "../audit/record.ts";
import { type Ctx, errors, HttpError, type SessionUser } from "../http.ts";
import { hashToken, newToken } from "./session.ts";
import { toUser, type UserRow } from "./users-repo.ts";

const TOUCH_MINUTES = 5;
const KEEP_EXPIRED_DAYS = 30;

type TokenRow = {
  id: string;
  name: string;
  scopes: TokenScope[] | null;
  created_at: Date;
  expires_at: Date;
  last_used_at: Date | null;
};

const iso = (d: Date) => new Date(d).toISOString();

const toToken = (r: TokenRow): ApiToken => ({
  id: r.id,
  name: r.name,
  scopes: r.scopes,
  createdAt: iso(r.created_at),
  expiresAt: iso(r.expires_at),
  lastUsedAt: r.last_used_at ? iso(r.last_used_at) : null,
});

export type TokenAuth = {
  user: SessionUser;
  scopes: TokenScope[] | null;
  token: { id: string; name: string };
};

/**
 * The QuackUI token a request presents. Anything else in `Authorization` belongs to a proxy in
 * front of QuackUI and is ignored.
 */
export function readApiToken(req: Request): string | null {
  const m = /^bearer\s+(.*)$/i.exec(req.headers.get("authorization") ?? "");
  // Whatever follows the prefix: a malformed token is refused, never ignored for the cookie.
  return m?.[1]?.startsWith(TOKEN_PREFIX) ? m[1].trimEnd() : null;
}

/** The live owner of a presented token; null when it is unknown, expired, revoked or ownerless. */
export async function tokenResolver(ctx: Ctx, token: string): Promise<TokenAuth | null> {
  const { sql, config } = ctx.deps;
  const issuer = config.oidc?.issuer ?? null;
  const [row]: (UserRow & {
    token_id: string;
    token_name: string;
    token_scopes: string | null;
    stale: boolean;
  })[] = await sql`
    SELECT t.id AS token_id, t.name AS token_name, to_json(t.scopes)::text AS token_scopes, u.*,
      (t.last_used_at IS NULL
        OR t.last_used_at < now() - make_interval(mins => ${TOUCH_MINUTES})) AS stale,
      EXISTS (SELECT 1 FROM user_identities i
              WHERE i.user_id = u.id AND i.issuer = ${issuer}::text) AS sso_linked
    FROM api_tokens t JOIN users u ON u.id = t.user_id
    WHERE t.token_hash = ${hashToken(token)}
      AND t.expires_at > now()
      AND t.auth_epoch = u.auth_epoch
      AND u.disabled_at IS NULL`;
  if (!row) return null;
  if (row.stale)
    await sql`UPDATE api_tokens SET last_used_at = now() WHERE id = ${row.token_id}
      AND (last_used_at IS NULL OR last_used_at < now() - make_interval(mins => ${TOUCH_MINUTES}))`;
  const scopes = row.token_scopes ? (JSON.parse(row.token_scopes) as TokenScope[]) : null;
  // A pending password change concerns password sessions only.
  return {
    user: { ...toUser(row), mustChangePassword: false, sessionId: null },
    scopes,
    token: { id: row.token_id, name: row.token_name },
  };
}

/** A user's usable and recently expired tokens, newest first. */
export async function listTokens(sql: SQL, userId: string): Promise<ApiToken[]> {
  const rows: (Omit<TokenRow, "scopes"> & { scopes: string | null })[] = await sql`
    SELECT t.id, t.name, to_json(t.scopes)::text AS scopes, t.created_at, t.expires_at, t.last_used_at
    FROM api_tokens t JOIN users u ON u.id = t.user_id AND u.auth_epoch = t.auth_epoch
    WHERE t.user_id = ${userId} ORDER BY t.created_at DESC, t.id`;
  return rows.map((r) => toToken({ ...r, scopes: r.scopes ? JSON.parse(r.scopes) : null }));
}

/**
 * Create a token for a signed-in user. Under the user's row lock the session is checked again, so
 * a disable or reset that committed meanwhile refuses it and a later one deletes it.
 */
export async function createToken(
  sql: SQL,
  me: SessionUser,
  req: CreateTokenRequest,
  audit: AuditFn,
): Promise<{ token: ApiToken; secret: string }> {
  const secret = `${TOKEN_PREFIX}${newToken()}`;
  const scopes = req.scopes ? [...new Set(req.scopes)] : null;
  const token = await sql.begin(async (tx) => {
    const [user]: UserRow[] = await tx`
      SELECT * FROM users WHERE id = ${me.id} AND disabled_at IS NULL FOR UPDATE`;
    const [session] = user
      ? await tx`SELECT 1 FROM sessions WHERE id = ${me.sessionId} AND auth_epoch = ${user.auth_epoch}`
      : [];
    if (!user || !session) throw errors.unauthorized();
    const [{ n }] = await tx`
      SELECT count(*)::int AS n FROM api_tokens
      WHERE user_id = ${me.id} AND auth_epoch = ${user.auth_epoch} AND expires_at > now()`;
    if (n >= MAX_TOKENS_PER_USER)
      throw new HttpError(
        409,
        "token_limit",
        `You can have at most ${MAX_TOKENS_PER_USER} API tokens; revoke one first`,
      );
    const [row]: TokenRow[] = await tx`
      INSERT INTO api_tokens (token_hash, user_id, auth_epoch, name, scopes, expires_at)
      VALUES (${hashToken(secret)}, ${me.id}, ${user.auth_epoch}, ${req.name},
              (SELECT array_agg(value) FROM json_array_elements_text(${scopes ? JSON.stringify(scopes) : "[]"}::text::json)),
              now() + make_interval(days => ${req.expiresInDays}))
      RETURNING id, name, created_at, expires_at, last_used_at`;
    const made = toToken({ ...(row as TokenRow), scopes });
    await audit(tx, {
      action: "token.create",
      target: { type: "token", id: made.id, name: made.name },
      details: { user: me.email, scopes: scopes ?? "all", expiresAt: made.expiresAt },
    });
    return made;
  });
  return { token, secret };
}

/** Revoke one of a user's tokens; false when they have no such token. */
export async function revokeToken(
  sql: SQL,
  userId: string,
  id: string,
  audit: AuditFn,
): Promise<boolean> {
  return sql.begin(async (tx) => {
    const [gone]: { name: string }[] = await tx`
      DELETE FROM api_tokens WHERE id = ${id} AND user_id = ${userId} RETURNING name`;
    if (!gone) return false;
    const [owner]: { email: string }[] = await tx`
      SELECT email::text AS email FROM users WHERE id = ${userId}`;
    await audit(tx, {
      action: "token.revoke",
      target: { type: "token", id, name: gone.name },
      details: { user: owner?.email ?? null, userId },
    });
    return true;
  });
}

/** Drop tokens that can't work again: long expired, or ended by an epoch change. */
export async function cleanupTokens(sql: SQL) {
  await sql`DELETE FROM api_tokens t USING users u
            WHERE u.id = t.user_id
              AND (t.expires_at <= now() - make_interval(days => ${KEEP_EXPIRED_DAYS})
                   OR t.auth_epoch <> u.auth_epoch)`;
}
