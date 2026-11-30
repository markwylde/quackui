import { isIP } from "node:net";
import type { EmailConfig } from "@quackui/shared";
import nodemailer from "nodemailer";
import { isNetworkFailure, isTlsFailure } from "./client.ts";
import { DeliveryError } from "./errors.ts";
import { type Message, messageHtml, messageText, messageTitle, oneLine } from "./message.ts";

type SmtpError = { code?: string; responseCode?: number; message?: string; command?: string };

/**
 * A failed send as a category. The server's own words are never repeated: a banner or a reply
 * would let an admin map hosts behind the firewall, and may hold an address or a token.
 */
export function smtpError(err: unknown): DeliveryError {
  const e = err as SmtpError;
  const code = e.responseCode;
  const temporary = code !== undefined ? code >= 400 && code < 500 : false;
  if (e.code === "ETLS" && (code !== undefined || !isNetworkFailure(e)))
    return new DeliveryError("tls", "A secure connection to the mail server couldn't be made", {
      temporary,
    });
  if (e.code === "EAUTH" || code === 530 || code === 534 || code === 535)
    return new DeliveryError("authentication", "The mail server refused the sign-in", {
      temporary,
    });
  if (code === 552)
    return new DeliveryError("too_large", "The mail server refused the message as too large");
  if (code !== undefined)
    return new DeliveryError(
      "rejected",
      temporary
        ? "The mail server turned the message away for now"
        : "The mail server rejected the message",
      { temporary },
    );
  if (e.code === "ETIMEDOUT")
    return new DeliveryError("timeout", "The mail server took too long to answer", {
      temporary: true,
    });
  if ((e.code === "ESOCKET" || e.code === undefined) && isTlsFailure(e))
    return new DeliveryError("tls", "A secure connection to the mail server couldn't be made");
  if (e.code === "EMESSAGE" && /size/i.test(e.message ?? ""))
    return new DeliveryError("too_large", "The message is larger than the mail server allows");
  if (e.code === "EENVELOPE" || e.code === "EMESSAGE")
    return new DeliveryError("rejected", "The mail server rejected the message");
  return new DeliveryError("cannot_connect", "The mail server couldn't be reached", {
    temporary: true,
  });
}

/** A message ready to send. */
export type Mail = {
  id: string;
  subject: string;
  text: string;
  html: string;
  headers?: Record<string, string>;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
};

/** Sends one report message to one recipient. */
export function sendEmail(
  config: EmailConfig,
  password: string | null,
  to: string,
  message: Message,
  opts: { timeoutMs: number; ca?: string },
): Promise<void> {
  const mail: Mail = {
    id: message.deliveryId,
    subject: messageTitle(message),
    text: messageText(message),
    html: messageHtml(message),
    headers: { "X-QuackUI-Delivery": message.deliveryId },
    attachments: (message.data?.files ?? []).map((f) => ({
      filename: oneLine(f.fileName),
      content: Buffer.from(f.bytes),
      contentType: f.mediaType,
    })),
  };
  return sendMail(config, password, to, mail, opts);
}

/** Sends one ready message to one recipient. */
export async function sendMail(
  config: EmailConfig,
  password: string | null,
  to: string,
  mail: Mail,
  opts: { timeoutMs: number; ca?: string },
): Promise<void> {
  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.tls === "implicit",
    requireTLS: config.tls === "starttls",
    ignoreTLS: config.tls === "none",
    ...(config.username && password ? { auth: { user: config.username, pass: password } } : {}),
    tls: {
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
      ...(isIP(config.host) ? {} : { servername: config.host }),
      ...(opts.ca ? { ca: opts.ca } : {}),
    },
    connectionTimeout: opts.timeoutMs,
    greetingTimeout: opts.timeoutMs,
    socketTimeout: opts.timeoutMs,
    dnsTimeout: opts.timeoutMs,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = new AbortController();
  const late = new Promise<never>((_, reject) => {
    // Each step has its own limit; this one ends a server that trickles.
    timer = setTimeout(() => {
      reject({ code: "ETIMEDOUT" });
      // Closes the connection: a send that went on could arrive beside its retry.
      stop.abort();
    }, opts.timeoutMs * 4);
  });
  const sending = transport.sendMail({
    signal: stop.signal,
    from: { name: oneLine(config.fromName), address: config.from },
    to: { name: "", address: to },
    envelope: { from: config.from, to: [to] },
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    messageId: `<${mail.id}@${config.from.split("@")[1]}>`,
    headers: { "Auto-Submitted": "auto-generated", ...mail.headers },
    attachments: mail.attachments ?? [],
  });
  try {
    await Promise.race([sending, late]);
  } catch (err) {
    sending.catch(() => {});
    throw smtpError(err);
  } finally {
    clearTimeout(timer);
    transport.close();
  }
}
