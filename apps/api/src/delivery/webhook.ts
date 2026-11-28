import { createHmac } from "node:crypto";
import { guardedRequest, type Network, statusError } from "./client.ts";
import { DeliveryError, retryAfterMs } from "./errors.ts";
import type { Message } from "./message.ts";

const EVENT = {
  schedule: "report.delivery",
  alert: "report.delivery",
  manual: "report.delivery",
  failure: "run.failed",
  alert_notice: "run.attention",
  test: "test",
} as const;

/** A webhook address: https, no credentials. */
export function webhookUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname) return null;
  url.hash = "";
  return url;
}

/**
 * The documented body (spec: Webhook body), within the size limit: blocks are left out, last
 * first, until it fits. Returns what was left out.
 */
export function webhookBody(m: Message, maxBytes: number): { body: string; omitted: string[] } {
  const base = {
    version: 1,
    event: EVENT[m.trigger],
    deliveryId: m.deliveryId,
    report: m.report,
    schedule: m.schedule,
    run: m.run,
    link: m.link,
    ...(m.note ? { note: m.note } : {}),
  };
  const d = m.data;
  if (!d) return { body: JSON.stringify(base), omitted: [] };
  const blocks = [...d.blocks];
  const omitted: string[] = [];
  for (;;) {
    const body = JSON.stringify({
      ...base,
      status: d.status,
      alert: d.alert
        ? {
            condition: d.alert.condition,
            matchCount: d.alert.matchCount,
            matches: d.alert.matches,
          }
        : null,
      periods: d.periods,
      notices: [...d.missing.map((t) => `Missing block: ${t}`), ...d.notices],
      blocks,
      omitted: [...m.omitted, ...omitted],
    });
    if (Buffer.byteLength(body) <= maxBytes) return { body, omitted };
    const last = blocks.pop();
    if (!last) throw new DeliveryError("too_large", "The message is larger than the size limit");
    omitted.unshift(`"${last.title}" was left out: the body would be too large`);
  }
}

/** HMAC-SHA256 of the timestamp and body, as `X-QuackUI-Signature` carries it. */
export const signature = (secret: string, timestamp: string, body: string) =>
  `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;

export async function sendWebhook(
  address: string,
  secret: string,
  message: Message,
  opts: { net: Network; timeoutMs: number; maxBytes: number; allowedHosts: string[] },
): Promise<{ omitted: string[] }> {
  const url = webhookUrl(address);
  if (!url) throw new DeliveryError("blocked", "Only https addresses are allowed");
  const { body, omitted } = webhookBody(message, opts.maxBytes);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const res = await guardedRequest(
    {
      url,
      headers: {
        "Content-Type": "application/json",
        "X-QuackUI-Delivery": message.deliveryId,
        "X-QuackUI-Timestamp": timestamp,
        "X-QuackUI-Signature": signature(secret, timestamp, body),
      },
      body,
      timeoutMs: opts.timeoutMs,
      allowPrivate: opts.allowedHosts.includes(url.hostname.toLowerCase()),
    },
    opts.net,
  );
  const bad = statusError(res, retryAfterMs(res.headers["retry-after"]));
  if (bad) throw bad;
  return { omitted };
}
