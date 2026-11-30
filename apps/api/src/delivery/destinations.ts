import {
  type Destination,
  type DestinationListResponse,
  type DestinationRequestSchema,
  type DestinationSummary,
  type DestinationType,
  type EmailConfig,
  EmailConfigSchema,
  SMTP_TLS_STRENGTH,
  type TestDestinationRequestSchema,
  type TestDestinationResponse,
} from "@quackui/shared";
import type { SQL } from "bun";
import type { z } from "zod";
import { type AuditFn, changesOf, recordAuditQuietly } from "../audit/record.ts";
import type { Config } from "../config.ts";
import { LOCKS } from "../db.ts";
import { errors, HttpError } from "../http.ts";
import { log } from "../log.ts";
import { parseJson } from "../sources/repo.ts";
import { type Network, systemNetwork } from "./client.ts";
import { type Mail, sendEmail, sendMail } from "./email.ts";
import { DeliveryError } from "./errors.ts";
import type { Message } from "./message.ts";
import { SecretBox, secretKeyMissing } from "./secrets.ts";
import { sendSlack } from "./slack.ts";
import { sendWebhook, webhookUrl } from "./webhook.ts";

export type DestinationRow = {
  id: string;
  type: DestinationType;
  name: string;
  enabled: boolean;
  account_email: boolean;
  config: unknown;
  secrets: unknown;
  revision: number;
  created_at: Date;
  updated_at: Date;
};

type Request = z.output<typeof DestinationRequestSchema>;

/**
 * Sealed with every destination, so that a key that can't decrypt is noticed even for one with
 * no secrets.
 */
const CHECK = "check";

const SECRET_FIELDS: Record<DestinationType, string[]> = {
  email: ["password"],
  slack: ["token"],
  webhook: ["address", "signingSecret"],
};

const invalid = (message: string) => new HttpError(400, "invalid_destination", message);
const reenter = (message: string) => new HttpError(400, "secrets_required", message);

const pgCode = (err: unknown) => {
  const e = err as { errno?: string; code?: string };
  return e?.errno ?? e?.code;
};

const sealedOf = (r: Pick<DestinationRow, "secrets">) =>
  (parseJson<Record<string, string>>(r.secrets) ?? {}) as Record<string, string>;

export const emailConfigOf = (r: Pick<DestinationRow, "config">): EmailConfig =>
  EmailConfigSchema.parse(parseJson(r.config));

export const domainAllowed = (config: EmailConfig, address: string) => {
  if (!config.allowedDomains.length) return true;
  const at = address.lastIndexOf("@");
  return config.allowedDomains.includes(address.slice(at + 1).toLowerCase());
};

export const destinationSummary = (
  r: Pick<DestinationRow, "id" | "type" | "name" | "enabled">,
): DestinationSummary => ({ id: r.id, type: r.type, name: r.name, enabled: r.enabled });

const COLUMNS = (sql: SQL) =>
  sql`d.id, d.type, d.name::text AS name, d.enabled, d.config, d.secrets, d.revision, d.created_at, d.updated_at,
    EXISTS (SELECT 1 FROM account_email_destination a WHERE a.destination_id = d.id) AS account_email`;

export class DestinationService {
  private readonly box: SecretBox;

  constructor(
    private readonly sql: SQL,
    private readonly config: Pick<Config, "secretKey" | "publicUrl" | "deliveries">,
    readonly network: Network = systemNetwork,
  ) {
    this.box = new SecretBox(config.secretKey);
  }

  private missingSettings(): string[] {
    return [
      ...(this.box.available ? [] : ["QUACKUI_SECRET_KEY"]),
      ...(this.config.publicUrl ? [] : ["QUACKUI_PUBLIC_URL"]),
    ];
  }

  private dto(r: DestinationRow & { schedule_count?: number }): Destination {
    const config = (parseJson<Record<string, unknown>>(r.config) ?? {}) as Record<string, unknown>;
    const secrets = sealedOf(r);
    return {
      ...destinationSummary(r),
      ...(r.type === "email" ? { email: emailConfigOf(r) } : {}),
      ...(r.type === "webhook" ? { host: String(config.host ?? "") } : {}),
      secrets: Object.fromEntries(SECRET_FIELDS[r.type].map((f) => [f, !!secrets[f]])),
      scheduleCount: r.schedule_count ?? 0,
      ...(r.type === "email" ? { accountEmail: r.account_email } : {}),
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    };
  }

  private select(sql: SQL) {
    return sql`
      SELECT ${COLUMNS(sql)},
        (SELECT count(DISTINCT s.schedule_id)::int FROM schedule_deliveries s
         WHERE s.destination_id = d.id) AS schedule_count
      FROM delivery_destinations d`;
  }

  /** Everything but secrets for admins; names only for editors. */
  async list(admin: boolean): Promise<DestinationListResponse> {
    const rows: (DestinationRow & { schedule_count: number })[] = await this.sql`
      ${this.select(this.sql)} ORDER BY d.name`;
    return {
      destinations: rows.map((r) => (admin ? this.dto(r) : destinationSummary(r))),
      missingSettings: this.missingSettings(),
    };
  }

  async get(id: string): Promise<Destination> {
    const [r]: DestinationRow[] = await this.sql`${this.select(this.sql)} WHERE d.id = ${id}`;
    if (!r) throw errors.notFound("Destination not found");
    return this.dto(r);
  }

  async row(id: string, sql: SQL = this.sql): Promise<DestinationRow | null> {
    const [r]: DestinationRow[] = await sql`
      SELECT ${COLUMNS(sql)} FROM delivery_destinations d WHERE d.id = ${id}`;
    return r ?? null;
  }

  private mapError(err: unknown) {
    if (pgCode(err) === "23505")
      return new HttpError(409, "name_taken", "A destination with that name already exists");
    return err;
  }

  /** The stored config and sealed secrets a request leaves, given what is stored now. */
  private async apply(
    id: string,
    body: Request,
    cur: DestinationRow | null,
  ): Promise<{ config: Record<string, unknown>; secrets: Record<string, string> }> {
    if (!this.box.available) throw secretKeyMissing();
    const stored = cur ? sealedOf(cur) : {};
    const secrets: Record<string, string> = {};
    const seal = async (field: string, text: string) => {
      secrets[field] = await this.box.seal(id, field, text);
    };
    const keep = async (field: string) => {
      // A value the key can't open would be useless: say so now.
      await this.box.open(id, field, stored[field] as string);
      secrets[field] = stored[field] as string;
    };
    await seal(CHECK, "ok");

    if (body.type === "email") {
      const { config } = body;
      const hasCredentials = !!config.username || body.password !== undefined;
      if (config.tls === "none" && hasCredentials)
        throw invalid("A username and password can't be sent without TLS");
      if (body.password !== undefined && !config.username)
        throw invalid("A password needs a username");
      if (config.username) {
        if (body.password !== undefined) await seal("password", body.password);
        else if (!stored.password) throw reenter("Enter the password");
        else {
          const was = emailConfigOf(cur as DestinationRow);
          if (
            was.host !== config.host ||
            was.port !== config.port ||
            was.username !== config.username ||
            SMTP_TLS_STRENGTH[config.tls] < SMTP_TLS_STRENGTH[was.tls]
          )
            throw reenter(
              "Enter the password again: the server, port, username or TLS mode changed",
            );
          await keep("password");
        }
      }
      return { config, secrets };
    }

    if (body.type === "slack") {
      if (body.token !== undefined) await seal("token", body.token);
      else if (stored.token) await keep("token");
      else throw reenter("Enter the bot token");
      return { config: {}, secrets };
    }

    let host = cur ? String(parseJson<Record<string, unknown>>(cur.config)?.host ?? "") : "";
    if (body.address !== undefined) {
      const url = webhookUrl(body.address);
      if (!url) throw invalid("The address must be a full https:// address without credentials");
      if (body.signingSecret === undefined)
        throw reenter("Enter the signing secret again: the address changed");
      host = url.host;
      await seal("address", url.href);
    } else if (stored.address) await keep("address");
    else throw reenter("Enter the address");
    if (body.signingSecret !== undefined) await seal("signingSecret", body.signingSecret);
    else if (stored.signingSecret) await keep("signingSecret");
    else throw reenter("Enter the signing secret");
    return { config: { host }, secrets };
  }

  async create(body: Request, userId: string, audit: AuditFn): Promise<Destination> {
    const id = crypto.randomUUID();
    const { config, secrets } = await this.apply(id, body, null);
    try {
      await this.sql.begin(async (tx) => {
        await tx`
          INSERT INTO delivery_destinations (id, type, name, enabled, config, secrets, created_by, updated_by)
          VALUES (${id}, ${body.type}, ${body.name}, ${body.enabled}, ${JSON.stringify(config)}::jsonb,
            ${JSON.stringify(secrets)}::jsonb, ${userId}, ${userId})`;
        await audit(tx, {
          action: "destination.create",
          target: { type: "destination", id, name: body.name },
          details: { type: body.type, enabled: body.enabled },
        });
      });
    } catch (err) {
      throw this.mapError(err);
    }
    return this.get(id);
  }

  /** Any edit bumps the revision and cancels what is still unsent. */
  async update(id: string, body: Request, userId: string, audit: AuditFn): Promise<Destination> {
    try {
      await this.sql.begin(async (tx) => {
        const [cur]: DestinationRow[] = await tx`
          SELECT ${COLUMNS(tx)} FROM delivery_destinations d WHERE d.id = ${id} FOR UPDATE`;
        if (!cur) throw errors.notFound("Destination not found");
        if (cur.type !== body.type) throw invalid("A destination's type can't be changed");
        const { config, secrets } = await this.apply(id, body, cur);
        await tx`
          UPDATE delivery_destinations SET name = ${body.name}, enabled = ${body.enabled},
            config = ${JSON.stringify(config)}::jsonb, secrets = ${JSON.stringify(secrets)}::jsonb,
            revision = revision + 1, updated_by = ${userId}, updated_at = now()
          WHERE id = ${id}`;
        await cancelPending(
          tx,
          tx`destination_id = ${id}`,
          body.enabled ? "destination_changed" : "destination_disabled",
        );
        const changes = changesOf(
          { name: cur.name, enabled: cur.enabled },
          { name: body.name, enabled: body.enabled },
        );
        // Whether settings changed and which secrets were replaced, never to what.
        await audit(tx, {
          action: "destination.update",
          target: { type: "destination", id, name: body.name },
          details: {
            type: body.type,
            ...(changes && { changes }),
            settingsChanged: !Bun.deepEquals(parseJson(cur.config), config),
            secretsReplaced: SECRET_FIELDS[body.type].filter(
              (f) => (body as Record<string, unknown>)[f] !== undefined,
            ),
          },
        });
      });
    } catch (err) {
      throw this.mapError(err);
    }
    return this.get(id);
  }

  async remove(id: string, audit: AuditFn): Promise<void> {
    await this.sql.begin(async (tx) => {
      const [cur]: { name: string; type: string }[] = await tx`
        SELECT name::text AS name, type FROM delivery_destinations WHERE id = ${id} FOR UPDATE`;
      if (!cur) throw errors.notFound("Destination not found");
      const [{ n }]: [{ n: number }] = await tx`
        SELECT count(DISTINCT schedule_id)::int AS n FROM schedule_deliveries
        WHERE destination_id = ${id}`;
      if (n)
        throw new HttpError(
          409,
          "destination_in_use",
          `${n} ${n === 1 ? "schedule uses" : "schedules use"} this destination; disable it instead`,
        );
      await cancelPending(tx, tx`destination_id = ${id}`, "destination_removed");
      await tx`DELETE FROM delivery_destinations WHERE id = ${id}`;
      await audit(tx, {
        action: "destination.delete",
        target: { type: "destination", id, name: cur.name },
        details: { type: cur.type },
      });
    });
  }

  /**
   * Chooses the email destination for account email, or stops using it. Not an edit: the revision
   * and what is waiting to be sent stay as they are.
   */
  async setAccountEmail(id: string, enabled: boolean, audit: AuditFn): Promise<Destination> {
    await this.sql.begin(async (tx) => {
      // One choice at a time, so each audits the one it replaced.
      await tx`SELECT pg_advisory_xact_lock(${LOCKS.accountEmail})`;
      const [cur]: DestinationRow[] = await tx`
        SELECT ${COLUMNS(tx)} FROM delivery_destinations d WHERE d.id = ${id} FOR KEY SHARE`;
      if (!cur) throw errors.notFound("Destination not found");
      if (cur.type !== "email") throw invalid("Account email needs an email destination");
      if (cur.account_email === enabled) return;
      const change = (r: Pick<DestinationRow, "id" | "name">, to: boolean) =>
        audit(tx, {
          action: "destination.update",
          target: { type: "destination", id: r.id, name: r.name },
          details: { type: "email", changes: { accountEmail: { from: !to, to } } },
        });
      if (enabled) {
        const was: { id: string; name: string }[] = await tx`
          SELECT d.id, d.name::text AS name FROM account_email_destination a
          JOIN delivery_destinations d ON d.id = a.destination_id`;
        for (const r of was) await change(r, false);
        await tx`
          INSERT INTO account_email_destination (destination_id) VALUES (${id})
          ON CONFLICT (only_row) DO UPDATE SET destination_id = excluded.destination_id`;
      } else await tx`DELETE FROM account_email_destination WHERE destination_id = ${id}`;
      await change(cur, enabled);
    });
    return this.get(id);
  }

  /** The destination account email goes through now; null while there is none or a setting is missing. */
  async accountEmail(): Promise<DestinationRow | null> {
    if (this.missingSettings().length) return null;
    const [r]: DestinationRow[] = await this.sql`
      SELECT ${COLUMNS(this.sql)} FROM delivery_destinations d
      WHERE d.enabled
        AND d.id = (SELECT destination_id FROM account_email_destination)`;
    return r ?? null;
  }

  /** Sends account email. Throws a DeliveryError, whose message is safe to show. */
  async sendAccountEmail(r: DestinationRow, to: string, mail: Mail): Promise<void> {
    await this.guarded(r, async () => {
      const config = emailConfigOf(r);
      const password = config.username ? await this.secret(r, "password") : null;
      const { timeoutMs } = this.config.deliveries;
      await sendMail(config, password, to, mail, { timeoutMs, ca: this.network.ca });
    });
  }

  private async secret(r: DestinationRow, field: string): Promise<string> {
    return this.box.open(r.id, field, sealedOf(r)[field] ?? "");
  }

  /** Sends one message to one target. Throws a DeliveryError, whose message is safe to show. */
  async send(
    r: DestinationRow,
    target: string | null,
    message: Message,
  ): Promise<{ omitted: string[] }> {
    const { timeoutMs, webhookMaxBytes, allowedHosts } = this.config.deliveries;
    const net = this.network;
    return this.guarded(r, async () => {
      if (r.type === "email") {
        const config = emailConfigOf(r);
        const password = config.username ? await this.secret(r, "password") : null;
        await sendEmail(config, password, target ?? "", message, { timeoutMs, ca: net.ca });
        return { omitted: [] };
      }
      if (r.type === "slack") {
        const token = await this.secret(r, "token");
        return await sendSlack(token, target ?? "", message, { net, timeoutMs });
      }
      const [address, secret] = [
        await this.secret(r, "address"),
        await this.secret(r, "signingSecret"),
      ];
      return await sendWebhook(address, secret, message, {
        net,
        timeoutMs,
        maxBytes: webhookMaxBytes,
        allowedHosts,
      });
    });
  }

  /** Runs a send with a key known to fit, turning every failure into a DeliveryError. */
  private async guarded<T>(r: DestinationRow, send: () => Promise<T>): Promise<T> {
    try {
      await this.secret(r, CHECK);
      return await send();
    } catch (err) {
      if (err instanceof DeliveryError) throw err;
      if (err instanceof HttpError && err.code.startsWith("secret_key_"))
        throw new DeliveryError("configuration", err.message);
      // Never the error itself: it may hold a secret.
      log.error("delivery failed unexpectedly", {
        destinationId: r.id,
        type: r.type,
        error: (err as Error)?.name ?? "unknown",
      });
      throw new DeliveryError("internal", "The message couldn't be sent", { temporary: true });
    }
  }

  async test(
    id: string,
    body: z.output<typeof TestDestinationRequestSchema>,
    audit: AuditFn,
  ): Promise<TestDestinationResponse> {
    const r = await this.row(id);
    if (!r) throw errors.notFound("Destination not found");
    if (r.type === "email") {
      if (!body.recipient) throw errors.badRequest("Enter an address to send the test to");
      if (!domainAllowed(emailConfigOf(r), body.recipient))
        throw errors.badRequest(`${body.recipient} isn't in an allowed domain`);
    }
    if (r.type === "slack" && !body.channel)
      throw errors.badRequest("Enter a channel to send the test to");
    const message: Message = {
      deliveryId: crypto.randomUUID(),
      trigger: "test",
      report: null,
      schedule: null,
      run: null,
      link: this.config.publicUrl ?? null,
      note: "",
      incomplete: false,
      omitted: [],
      data: null,
    };
    const target = { email: body.recipient, slack: body.channel, webhook: null }[r.type] ?? null;
    let out: TestDestinationResponse;
    try {
      await this.send(r, target, message);
      out = { ok: true, category: null, message: "The test message was sent" };
    } catch (err) {
      if (!(err instanceof DeliveryError)) throw err;
      out = { ok: false, category: err.category, message: err.message };
    }
    // The message is out either way, so its result is answered even if this fails.
    await recordAuditQuietly(() =>
      audit(this.sql, {
        action: "destination.test",
        outcome: out.ok ? "success" : "failure",
        target: { type: "destination", id, name: r.name },
        details: { type: r.type, to: target, ...(out.category && { reason: out.category }) },
      }),
    );
    return out;
  }
}

/** Cancels unsent deliveries in the caller's transaction. */
export async function cancelPending(tx: SQL, where: unknown, reason: string): Promise<void> {
  await tx`
    UPDATE deliveries SET status = 'cancelled', reason = ${reason}, next_attempt_at = NULL,
      finished_at = now()
    WHERE status = 'pending' AND ${where}`;
}
