import type { SsoErrorCode } from "@quackui/shared";
import type { SQL } from "bun";
import type { OidcConfig } from "../config.ts";
import { log } from "../log.ts";
import type { ResolvedClaims } from "./oidc.ts";
import { createSession } from "./session.ts";
import type { UserRow } from "./users-repo.ts";

/** A sign-in or link the callback refuses; `reason` goes to the server log only. */
export class SsoRefusal extends Error {
  constructor(
    readonly code: SsoErrorCode,
    readonly reason: string,
  ) {
    super(reason);
  }
}

export type FlowRow = {
  state_hash: string;
  nonce: string;
  code_verifier: string;
  return_to: string;
  link_user_id: string | null;
  link_session_id: string | null;
};

export type SignInInput = {
  settings: OidcConfig;
  claims: ResolvedClaims;
  flow: FlowRow;
  /** sha256 of the session cookie the browser sent, if any; it is replaced. */
  incomingSessionId: string | null;
  /** For a link flow: the incoming session is live and belongs to the user who started it. */
  linkSessionValid: boolean;
  meta: { userAgent: string | null; ip: string };
};

export type SignInResult = { token: string; userId: string; created: boolean; linked: boolean };

const isUniqueViolation = (err: unknown) => {
  const e = err as { errno?: string; code?: string };
  return e?.errno === "23505" || e?.code === "23505";
};

/** Exact domain match ignoring case; `sub.example.com` does not match `example.com`. */
export function domainAllowed(email: string | null, verified: boolean, allowed: string[]) {
  if (allowed.length === 0) return true;
  if (!email || !verified) return false;
  const at = email.lastIndexOf("@");
  return at > 0 && allowed.includes(email.slice(at + 1).toLowerCase());
}

/**
 * Match, link or create the account, sync mapped groups and create the session, in one
 * transaction. A uniqueness conflict (a concurrent first sign-in) retries once.
 */
export async function completeSignIn(sql: SQL, input: SignInInput): Promise<SignInResult> {
  const { settings, claims, flow } = input;
  if (!claims.subject) throw new SsoRefusal("failed", "no subject");
  if (!domainAllowed(claims.email, claims.emailVerified, settings.allowedDomains)) {
    throw new SsoRefusal("domain", "email domain not allowed or not verified");
  }
  if (flow.link_user_id && !input.linkSessionValid) {
    throw new SsoRefusal("failed", "link callback without the session that started it");
  }
  for (let attempt = 0; ; attempt++) {
    try {
      return await sql.begin((tx) => signInTx(tx, input));
    } catch (err) {
      if (attempt === 0 && isUniqueViolation(err)) continue;
      throw err;
    }
  }
}

async function signInTx(tx: SQL, input: SignInInput): Promise<SignInResult> {
  const { settings, claims, flow } = input;
  const { issuer } = settings;
  const subject = claims.subject;
  // Serialise sign-ins of one identity so concurrent first sign-ins make one account.
  await tx`SELECT pg_advisory_xact_lock(hashtext(${`oidc:${issuer}`}), hashtext(${subject}))`;
  const [identity]: { user_id: string }[] = await tx`
    SELECT user_id FROM user_identities WHERE issuer = ${issuer} AND subject = ${subject}`;

  let user: UserRow | undefined;
  let created = false;
  let linked = false;

  if (flow.link_user_id) {
    [user] = await tx`SELECT * FROM users WHERE id = ${flow.link_user_id} FOR UPDATE`;
    if (!user || user.disabled_at) throw new SsoRefusal("failed", "link account unavailable");
    // Re-check the starting session under the user's row lock, so a reset, disable or password
    // change that committed after the callback's first check (and bumped the epoch or deleted
    // the session) can't be raced into a permanent link.
    const [live] = await tx`
      SELECT 1 FROM sessions
      WHERE id = ${flow.link_session_id} AND id = ${input.incomingSessionId}
        AND user_id = ${user.id} AND auth_epoch = ${user.auth_epoch}`;
    if (!live) throw new SsoRefusal("failed", "link session ended");
    if (identity && identity.user_id !== user.id) {
      throw new SsoRefusal("link_conflict", "identity belongs to another account");
    }
    if (!identity) {
      const [other] = await tx`
        SELECT 1 FROM user_identities WHERE user_id = ${user.id} AND issuer = ${issuer}`;
      if (other) throw new SsoRefusal("link_conflict", "account has another identity at issuer");
      await tx`INSERT INTO user_identities (issuer, subject, user_id)
               VALUES (${issuer}, ${subject}, ${user.id})`;
      linked = true;
    }
  } else if (identity) {
    [user] = await tx`SELECT * FROM users WHERE id = ${identity.user_id} FOR UPDATE`;
  } else {
    if (!claims.email || !claims.emailVerified) {
      throw new SsoRefusal("unverified", "new identity without a verified email");
    }
    const [match]: UserRow[] = await tx`
      SELECT * FROM users WHERE email = ${claims.email} FOR UPDATE`;
    if (match) {
      if (match.role === "admin") throw new SsoRefusal("refused", "email matches an admin");
      if (match.disabled_at) throw new SsoRefusal("refused", "account disabled");
      const [other] = await tx`
        SELECT 1 FROM user_identities WHERE user_id = ${match.id} AND issuer = ${issuer}`;
      if (other) throw new SsoRefusal("refused", "account linked to another subject");
      user = match;
      linked = true;
    } else {
      [user] = await tx`
        INSERT INTO users (email, display_name, role, password_hash)
        VALUES (${claims.email}, ${(claims.name ?? claims.email).slice(0, 200)}, 'viewer', NULL)
        RETURNING *`;
      created = true;
    }
    if (!user) throw new Error("account not found");
    await tx`INSERT INTO user_identities (issuer, subject, user_id)
             VALUES (${issuer}, ${subject}, ${user.id})`;
  }
  if (!user) throw new SsoRefusal("failed", "linked account missing");
  if (user.disabled_at) throw new SsoRefusal("refused", "account disabled");

  const verified = claims.emailVerified ? claims.email : null;
  await tx`
    UPDATE user_identities SET
      verified_email = ${verified},
      verified_at = ${verified ? new Date() : null},
      last_sign_in_at = now()
    WHERE issuer = ${issuer} AND subject = ${subject}`;

  await syncGroups(tx, user.id, claims.groups, settings);

  if (input.incomingSessionId) await tx`DELETE FROM sessions WHERE id = ${input.incomingSessionId}`;
  const token = await createSession(tx, user.id, user.auth_epoch, {
    ...input.meta,
    oidcIssuer: issuer,
  });
  return { token, userId: user.id, created, linked };
}

export type ResolvedMap = {
  /** Claim value → group ids. */
  byClaim: Map<string, string[]>;
  mapped: Set<string>;
  unresolved: string[];
};

/** Resolve map names to existing groups other than Everyone, case-insensitively. */
export async function resolveGroupMap(sql: SQL, map: OidcConfig["groupMap"]): Promise<ResolvedMap> {
  const names = [...new Set(Object.values(map).flat())];
  const groups: { id: string; name: string; builtin: boolean }[] =
    names.length === 0 ? [] : await sql`SELECT id, name::text AS name, builtin FROM groups`;
  const byName = new Map(groups.filter((g) => !g.builtin).map((g) => [g.name.toLowerCase(), g.id]));
  const unresolved = new Set<string>();
  const byClaim = new Map<string, string[]>();
  const mapped = new Set<string>();
  for (const [claim, targets] of Object.entries(map)) {
    const ids: string[] = [];
    for (const t of targets) {
      const id = byName.get(t.toLowerCase());
      if (id) {
        ids.push(id);
        mapped.add(id);
      } else unresolved.add(t);
    }
    byClaim.set(claim, ids);
  }
  return { byClaim, mapped, unresolved: [...unresolved] };
}

/**
 * Make the user's mapped memberships match the claim (D7). Claimed mapped groups are added and
 * marked managed; unclaimed mapped memberships and managed memberships of groups no longer mapped
 * are removed. A missing claim counts as empty.
 */
export async function syncGroups(
  tx: SQL,
  userId: string,
  claimed: string[] | null,
  settings: Pick<OidcConfig, "groupMap" | "groupsClaim">,
) {
  const resolved = await resolveGroupMap(tx, settings.groupMap);
  if (resolved.unresolved.length) {
    log.warn("oidc group map names unknown groups", { groups: resolved.unresolved });
  }
  if (claimed === null && resolved.mapped.size > 0) {
    log.warn("oidc groups claim missing or unusable; removing mapped memberships", {
      claim: settings.groupsClaim,
    });
  }
  const want = new Set((claimed ?? []).flatMap((c) => resolved.byClaim.get(c) ?? []));
  for (const groupId of want) {
    await tx`INSERT INTO group_members (group_id, user_id, sso_managed)
             VALUES (${groupId}, ${userId}, true)
             ON CONFLICT (group_id, user_id) DO UPDATE SET sso_managed = true`;
  }
  const current: { group_id: string; sso_managed: boolean }[] = await tx`
    SELECT group_id, sso_managed FROM group_members WHERE user_id = ${userId}`;
  for (const m of current) {
    if (want.has(m.group_id)) continue;
    if (resolved.mapped.has(m.group_id) || m.sso_managed) {
      await tx`DELETE FROM group_members WHERE group_id = ${m.group_id} AND user_id = ${userId}`;
    }
  }
}

/**
 * At startup with SSO configured: remove managed memberships of groups no map entry resolves to,
 * so a removed mapping or renamed group takes effect without waiting for sign-ins.
 */
export async function reconcileManagedMemberships(
  sql: SQL,
  settings: Pick<OidcConfig, "groupMap">,
): Promise<number> {
  const resolved = await resolveGroupMap(sql, settings.groupMap);
  if (resolved.unresolved.length) {
    log.warn("oidc group map names unknown groups", { groups: resolved.unresolved });
  }
  const managed: { group_id: string; user_id: string }[] = await sql`
    SELECT group_id, user_id FROM group_members WHERE sso_managed`;
  const stale = managed.filter((m) => !resolved.mapped.has(m.group_id));
  for (const m of stale) {
    await sql`DELETE FROM group_members
              WHERE group_id = ${m.group_id} AND user_id = ${m.user_id} AND sso_managed`;
  }
  if (stale.length) {
    log.info("removed sso-managed memberships of unmapped groups", { removed: stale.length });
  }
  return stale.length;
}

/** Warn when password sign-in is admins-only and no active admin could use it. */
export async function warnIfNoPasswordAdmin(sql: SQL, passwordLogin: "all" | "admins") {
  if (passwordLogin !== "admins") return false;
  const [row] = await sql`
    SELECT 1 FROM users WHERE role = 'admin' AND disabled_at IS NULL AND password_hash IS NOT NULL
    LIMIT 1`;
  if (row) return false;
  log.warn(
    "password sign-in is limited to admins but no active admin has a password; set QUACKUI_PASSWORD_LOGIN=all to recover if the provider is unavailable",
  );
  return true;
}
