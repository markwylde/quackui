import type { SQL } from "bun";
import type { Config } from "../config.ts";
import type { Ctx, SessionUser } from "../http.ts";
import { toUser, type UserRow } from "./users-repo.ts";

export const SESSION_COOKIE = "quackui_session";
export const SESSION_IDLE_DAYS = 14;
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Buffer.from(bytes).toString("base64url");
}

export function hashToken(token: string): string {
  return new Bun.CryptoHasher("sha256").update(token).digest("hex");
}

export function sessionCookie(token: string, secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_IDLE_DAYS * 24 * 3600}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}

export function readSessionToken(req: Request): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === SESSION_COOKIE) return v.join("=") || null;
  }
  return null;
}

export type SessionMeta = {
  userAgent: string | null;
  ip: string;
  /** The issuer for a session created by single sign-on; omitted for password sessions. */
  oidcIssuer?: string;
};

/**
 * Create a session carrying the user's auth_epoch as read when the credentials were checked.
 * If the epoch changed since (reset/disable raced the login), the session is dead on arrival.
 */
export async function createSession(
  sql: SQL,
  userId: string,
  authEpoch: number,
  meta: SessionMeta,
): Promise<string> {
  const token = newToken();
  const method = meta.oidcIssuer ? "sso" : "password";
  await sql`INSERT INTO sessions (id, user_id, auth_epoch, user_agent, ip, auth_method, oidc_issuer)
            VALUES (${hashToken(token)}, ${userId}, ${authEpoch}, ${meta.userAgent}, ${meta.ip},
                    ${method}, ${meta.oidcIssuer ?? null})`;
  return token;
}

/** What makes a session valid beyond its epoch and idle time. */
export type SessionPolicy = {
  /** Password sessions of non-admins end when password sign-in is limited to admins. */
  passwordLogin: Config["passwordLogin"];
  /** SSO sessions need this issuer (null: SSO is off, so none are valid) and a maximum age. */
  oidc: { issuer: string; sessionMaxHours: number } | null;
};

export const DEFAULT_SESSION_POLICY: SessionPolicy = { passwordLogin: "all", oidc: null };

export const sessionPolicy = (config: Pick<Config, "passwordLogin" | "oidc">): SessionPolicy => ({
  passwordLogin: config.passwordLogin,
  oidc: config.oidc
    ? { issuer: config.oidc.issuer, sessionMaxHours: config.oidc.sessionMaxHours }
    : null,
});

/**
 * Look up a live session. When its activity timestamp is refreshed (at most every 5 minutes),
 * `touched` is true and the caller re-issues the cookie so the browser's expiry slides too.
 */
export async function loadSession(
  sql: SQL,
  token: string,
  now = new Date(),
  policy: SessionPolicy = DEFAULT_SESSION_POLICY,
): Promise<(SessionUser & { touched: boolean }) | null> {
  const id = hashToken(token);
  const issuer = policy.oidc?.issuer ?? null;
  const maxHours = policy.oidc?.sessionMaxHours ?? 0;
  const allPasswords = policy.passwordLogin === "all";
  const rows: (UserRow & {
    session_id: string;
    last_seen_at: Date;
    auth_method: "password" | "sso";
  })[] = await sql`
    SELECT s.id AS session_id, s.last_seen_at, s.auth_method, u.*,
      EXISTS (SELECT 1 FROM user_identities i
              WHERE i.user_id = u.id AND i.issuer = ${issuer}::text) AS sso_linked
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.id = ${id}
      AND s.auth_epoch = u.auth_epoch
      AND u.disabled_at IS NULL
      AND s.last_seen_at > ${now}::timestamptz - make_interval(days => ${SESSION_IDLE_DAYS})
      AND (
        (s.auth_method = 'password' AND (${allPasswords} OR u.role = 'admin'))
        OR (s.auth_method = 'sso' AND s.oidc_issuer = ${issuer}::text
            AND s.created_at > ${now}::timestamptz - make_interval(hours => ${maxHours}))
      )`;
  const row = rows[0];
  if (!row) return null;
  const touched = now.getTime() - new Date(row.last_seen_at).getTime() > TOUCH_INTERVAL_MS;
  if (touched) await sql`UPDATE sessions SET last_seen_at = ${now} WHERE id = ${id}`;
  const user = toUser(row);
  // Only a session that used the password has to change it.
  const mustChangePassword = user.mustChangePassword && row.auth_method === "password";
  return { ...user, mustChangePassword, sessionId: id, touched };
}

/** Whether there was a session to delete. */
export async function deleteSession(sql: SQL, sessionId: string): Promise<boolean> {
  const gone = await sql`DELETE FROM sessions WHERE id = ${sessionId} RETURNING 1`;
  return gone.length > 0;
}

export async function sessionResolver(ctx: Ctx): Promise<SessionUser | null> {
  const token = readSessionToken(ctx.req);
  if (!token) return null;
  const session = await loadSession(
    ctx.deps.sql,
    token,
    new Date(),
    sessionPolicy(ctx.deps.config),
  );
  if (!session) return null;
  const { touched, ...user } = session;
  if (touched) ctx.headers.append("set-cookie", sessionCookie(token, ctx.secureCookies));
  return user;
}

/** Purge expired sessions (housekeeping; validity is enforced at lookup regardless). */
export async function cleanupSessions(sql: SQL, now = new Date()) {
  await sql`DELETE FROM sessions s USING users u
            WHERE s.user_id = u.id
              AND (s.last_seen_at <= ${now}::timestamptz - make_interval(days => ${SESSION_IDLE_DAYS})
                   OR s.auth_epoch <> u.auth_epoch)`;
  await sql`DELETE FROM login_attempts WHERE attempted_at <= ${now}::timestamptz - interval '24 hours'`;
  await sql`DELETE FROM oidc_flows WHERE expires_at <= ${now}`;
  await sql`DELETE FROM password_resets WHERE expires_at <= ${now}`;
}

/**
 * Delete sessions the policy has ended, so they stay ended if the settings or a role change
 * back: SSO sessions of another issuer (all of them when SSO is off) or past the maximum age,
 * and non-admin password sessions when password sign-in is limited to admins.
 */
export async function purgeEndedSessions(sql: SQL, policy: SessionPolicy, userId?: string) {
  const issuer = policy.oidc?.issuer ?? null;
  const maxHours = policy.oidc?.sessionMaxHours ?? 0;
  const forUser = userId ?? null;
  const rows = await sql`
    DELETE FROM sessions s USING users u
    WHERE s.user_id = u.id
      AND (${forUser}::uuid IS NULL OR s.user_id = ${forUser}::uuid)
      AND (
        (s.auth_method = 'sso' AND (s.oidc_issuer IS DISTINCT FROM ${issuer}::text
          OR s.created_at <= now() - make_interval(hours => ${maxHours})))
        OR (s.auth_method = 'password' AND ${policy.passwordLogin === "admins"} AND u.role <> 'admin')
      )
    RETURNING s.id`;
  return rows.length;
}
