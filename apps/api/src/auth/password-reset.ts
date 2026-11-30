/**
 * Resetting a forgotten password by emailed link (forgotten-password-email). The request does no
 * account work: a job looks the account up, so the answer and its timing say nothing about it.
 */
import { INVALID_RESET_LINK, type ResetByLinkRequest } from "@quackui/shared";
import type { SQL } from "bun";
import type { PgBoss } from "pg-boss";
import { recordAudit, recordAuditQuietly } from "../audit/record.ts";
import type { Config } from "../config.ts";
import { type DestinationService, domainAllowed, emailConfigOf } from "../delivery/destinations.ts";
import type { Mail } from "../delivery/email.ts";
import { DeliveryError } from "../delivery/errors.ts";
import { escapeHtml } from "../delivery/message.ts";
import { errors, HttpError } from "../http.ts";
import { hashPassword, verifyPassword } from "./password.ts";
import { forgiveEmail } from "./ratelimit.ts";
import { hashToken, newToken } from "./session.ts";
import type { UserRow } from "./users-repo.ts";

export const PASSWORD_RESET_QUEUE = "auth.password-reset";
export const RESET_TTL_MINUTES = 60;

/** A typed address is personal data, so jobs don't linger. */
export const PASSWORD_RESET_QUEUE_OPTIONS = {
  retryLimit: 3,
  retryDelay: 15,
  retryBackoff: true,
  retentionSeconds: 3600,
  deleteAfterSeconds: 3600,
};

export type ResetJob = { email: string; ip: string; at: number };

const invalidLink = () =>
  new HttpError(
    400,
    INVALID_RESET_LINK,
    "This link isn't valid any more. It may have been used or have expired.",
  );

export function resetMail(publicUrl: string, token: string): Mail {
  // In the fragment, so it reaches no server or proxy log.
  const link = `${publicUrl}/reset-password#token=${token}`;
  const lines = [
    "Someone asked to reset the password of your QuackUI account.",
    `To choose a new password, open this link within ${RESET_TTL_MINUTES} minutes. It works once.`,
  ];
  const after = "If it wasn't you, ignore this email: your password stays as it is.";
  return {
    id: crypto.randomUUID(),
    subject: "Reset your QuackUI password",
    text: [...lines, "", link, "", after].join("\n"),
    html: `<!doctype html><html><body><h2>Reset your QuackUI password</h2>${lines
      .map((l) => `<p>${escapeHtml(l)}</p>`)
      .join(
        "",
      )}<p><a href="${escapeHtml(link)}">Choose a new password</a></p><p>${escapeHtml(after)}</p></body></html>`,
  };
}

export class PasswordResetService {
  boss: PgBoss | null = null;

  constructor(
    private readonly sql: SQL,
    private readonly config: Pick<Config, "publicUrl" | "passwordLogin">,
    private readonly destinations: DestinationService,
  ) {}

  async available(): Promise<boolean> {
    return (await this.destinations.accountEmail()) !== null;
  }

  async request(request: Omit<ResetJob, "at">): Promise<void> {
    if (!this.boss) throw new Error("jobs aren't running");
    const job: ResetJob = { ...request, at: Date.now() };
    await this.boss.send(PASSWORD_RESET_QUEUE, job);
  }

  /** Why an account can't reset its password by link; null if it can. */
  private refusal(user: UserRow | undefined): string | null {
    if (!user) return "unknown_email";
    if (user.disabled_at) return "disabled";
    if (!user.password_hash) return "no_password";
    if (this.config.passwordLogin === "admins" && user.role !== "admin")
      return "password_not_allowed";
    return null;
  }

  /** Handles one request. Throws to be tried again. */
  async process({ email, ip, at }: ResetJob, lastTry: boolean): Promise<void> {
    // The queue's own retention is only swept now and then.
    if (Date.now() - at > RESET_TTL_MINUTES * 60_000) return;
    const [user]: UserRow[] = await this.sql`SELECT * FROM users WHERE email = ${email}`;
    const record = (reason?: string) =>
      recordAuditQuietly(() =>
        recordAudit(
          this.sql,
          { kind: "anonymous" },
          {
            action: "auth.password_reset_request",
            outcome: reason ? "failure" : "success",
            target: { type: "user", id: user?.id ?? null, name: email },
            details: reason ? { reason } : {},
          },
          ip,
        ),
      );
    try {
      await record(await this.send(user, lastTry));
    } catch (err) {
      // Never an unexplained silence, whatever went wrong.
      if (lastTry) await record("internal");
      throw err;
    }
  }

  /** Emails a link; returns why not, if it wasn't sent. Throws to be tried again. */
  private async send(user: UserRow | undefined, lastTry: boolean): Promise<string | undefined> {
    const refusal = this.refusal(user);
    if (!user || refusal) return refusal ?? "unknown_email";
    // The one chosen now, whatever it was when the request was made.
    const destination = await this.destinations.accountEmail();
    if (!destination || !this.config.publicUrl) return "not_set_up";
    if (!domainAllowed(emailConfigOf(destination), user.email)) return "domain_not_allowed";

    const token = newToken();
    const changed = await this.sql.begin(async (tx) => {
      // As it is now, and not changing until the link exists: a role change deletes the links.
      const [now]: UserRow[] = await tx`SELECT * FROM users WHERE id = ${user.id} FOR SHARE`;
      const why = now?.email === user.email ? this.refusal(now) : "unknown_email";
      if (!now || why) return why;
      await tx`
        INSERT INTO password_resets (id, user_id, auth_epoch, expires_at)
        VALUES (${hashToken(token)}, ${now.id}, ${now.auth_epoch},
                now() + make_interval(mins => ${RESET_TTL_MINUTES}))`;
      return null;
    });
    if (changed) return changed;
    try {
      const mail = resetMail(this.config.publicUrl, token);
      await this.destinations.sendAccountEmail(destination, user.email, mail);
    } catch (err) {
      if (!(err instanceof DeliveryError)) throw err;
      if (err.temporary && !lastTry) throw err;
      // The link stays: a send that timed out may still arrive.
      return err.category;
    }
  }

  /** Sets a new password with a link's token. */
  async reset({ token, newPassword }: ResetByLinkRequest, ip: string): Promise<void> {
    const id = hashToken(token);
    const [link]: { user_id: string }[] = await this.sql`
      SELECT user_id FROM password_resets WHERE id = ${id} AND expires_at > now()`;
    if (!link) throw invalidLink();
    await this.sql.begin(async (tx) => {
      // Under the user's lock, like every other password change; the link is then used only once.
      const [user]: UserRow[] = await tx`
        SELECT * FROM users WHERE id = ${link.user_id} FOR UPDATE`;
      if (!user || this.refusal(user)) throw invalidLink();
      const used = await tx`
        DELETE FROM password_resets
        WHERE id = ${id} AND auth_epoch = ${user.auth_epoch} AND expires_at > clock_timestamp()
        RETURNING 1`;
      if (!used.length) throw invalidLink();
      // Refusing the password rolls back, so the link still works.
      if (user.password_hash && (await verifyPassword(newPassword, user.password_hash)))
        throw errors.badRequest("The new password must be different from the current one");
      const hash = await hashPassword(newPassword);
      await tx`
        UPDATE users SET password_hash = ${hash}, must_change_password = false,
               auth_epoch = auth_epoch + 1, updated_at = now()
        WHERE id = ${user.id}`;
      await tx`DELETE FROM password_resets WHERE user_id = ${user.id}`;
      await tx`DELETE FROM sessions WHERE user_id = ${user.id}`;
      const tokens = await tx`DELETE FROM api_tokens WHERE user_id = ${user.id} RETURNING 1`;
      await forgiveEmail(tx, user.email);
      await recordAudit(
        tx,
        { kind: "user", id: user.id, name: user.display_name, email: user.email },
        {
          action: "auth.password_reset",
          target: { type: "user", id: user.id, name: user.email },
          details: tokens.length ? { tokensRevoked: tokens.length } : {},
        },
        ip,
      );
    });
  }
}
