import type { SQL } from "bun";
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

/**
 * Create a session carrying the user's auth_epoch as read when the password was verified.
 * If the epoch changed since (reset/disable raced the login), the session is dead on arrival.
 */
export async function createSession(
  sql: SQL,
  userId: string,
  authEpoch: number,
  meta: { userAgent: string | null; ip: string },
): Promise<string> {
  const token = newToken();
  await sql`INSERT INTO sessions (id, user_id, auth_epoch, user_agent, ip)
            VALUES (${hashToken(token)}, ${userId}, ${authEpoch}, ${meta.userAgent}, ${meta.ip})`;
  return token;
}

/**
 * Look up a live session. When its activity timestamp is refreshed (at most every 5 minutes),
 * `touched` is true and the caller re-issues the cookie so the browser's expiry slides too.
 */
export async function loadSession(
  sql: SQL,
  token: string,
  now = new Date(),
): Promise<(SessionUser & { touched: boolean }) | null> {
  const id = hashToken(token);
  const rows: (UserRow & { session_id: string; last_seen_at: Date })[] = await sql`
    SELECT s.id AS session_id, s.last_seen_at, u.*
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.id = ${id}
      AND s.auth_epoch = u.auth_epoch
      AND u.disabled_at IS NULL
      AND s.last_seen_at > ${now}::timestamptz - make_interval(days => ${SESSION_IDLE_DAYS})`;
  const row = rows[0];
  if (!row) return null;
  const touched = now.getTime() - new Date(row.last_seen_at).getTime() > TOUCH_INTERVAL_MS;
  if (touched) await sql`UPDATE sessions SET last_seen_at = ${now} WHERE id = ${id}`;
  return { ...toUser(row), sessionId: id, touched };
}

export async function deleteSession(sql: SQL, sessionId: string) {
  await sql`DELETE FROM sessions WHERE id = ${sessionId}`;
}

export async function sessionResolver(ctx: Ctx): Promise<SessionUser | null> {
  const token = readSessionToken(ctx.req);
  if (!token) return null;
  const session = await loadSession(ctx.deps.sql, token);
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
}
