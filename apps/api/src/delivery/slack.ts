import { guardedRequest, type Network, statusError } from "./client.ts";
import { DeliveryError, retryAfterMs } from "./errors.ts";
import { LINK_TEXT, type Message, messageParts, messageTitle, oneLine } from "./message.ts";

const API = "https://slack.com/api/";

/** Slack's refusals, as something the admin or editor can act on. */
const REFUSALS: Record<string, string> = {
  not_in_channel: "The bot isn't in the channel: invite it there",
  channel_not_found:
    "Slack can't find the channel: check its name, and invite the bot if it's private",
  is_archived: "The channel is archived",
  invalid_auth: "Slack refused the bot token: an admin must enter a new one",
  not_authed: "Slack refused the bot token: an admin must enter a new one",
  token_revoked: "The bot token was revoked: an admin must enter a new one",
  token_expired: "The bot token has expired: an admin must enter a new one",
  account_inactive: "The bot's account is no longer active in Slack",
  missing_scope: "The bot lacks a permission: it needs chat:write, and files:write to send files",
  no_permission: "The bot isn't allowed to do that in this channel",
  restricted_action: "Slack's settings don't let the bot post in this channel",
  access_denied: "Slack refused the bot access",
  org_login_required: "Slack refused the bot access",
};
const TEMPORARY = new Set([
  "ratelimited",
  "rate_limited",
  "internal_error",
  "fatal_error",
  "service_unavailable",
  "request_timeout",
  "team_added_to_org",
]);
const AUTH = new Set([
  "invalid_auth",
  "not_authed",
  "token_revoked",
  "token_expired",
  "account_inactive",
]);

/** Slack's escapes: what's left can't be a link, a mention or a channel-wide notice. */
export const escapeSlack = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

type SlackReply = { ok?: boolean; error?: string } & Record<string, unknown>;

type Client = { token: string; net: Network; timeoutMs: number };

async function call(c: Client, method: string, body: Record<string, unknown>, form = false) {
  const res = await guardedRequest(
    {
      url: new URL(method, API),
      headers: {
        Authorization: `Bearer ${c.token}`,
        "Content-Type": form
          ? "application/x-www-form-urlencoded"
          : "application/json; charset=utf-8",
      },
      body: form
        ? new URLSearchParams(body as Record<string, string>).toString()
        : JSON.stringify(body),
      timeoutMs: c.timeoutMs,
    },
    c.net,
  );
  const wait = retryAfterMs(res.headers["retry-after"]);
  const bad = statusError(res, wait);
  if (bad) throw bad;
  let reply: SlackReply;
  try {
    reply = JSON.parse(new TextDecoder().decode(res.body)) as SlackReply;
  } catch {
    throw new DeliveryError("server_error", "Slack's answer couldn't be read", {
      temporary: true,
    });
  }
  if (reply?.ok === true) return reply;
  const error = typeof reply?.error === "string" ? reply.error : "";
  if (TEMPORARY.has(error))
    throw new DeliveryError("rate_limited", "Slack asked to try again later", {
      temporary: true,
      retryAfterMs: wait,
    });
  // Only known codes are repeated: anything else Slack says stays out of history.
  throw new DeliveryError(
    AUTH.has(error) ? "authentication" : "rejected",
    REFUSALS[error] ??
      (/^[a-z_]{1,60}$/.test(error) ? `Slack refused: ${error}` : "Slack refused the message"),
  );
}

/** The address Slack gives for an upload must be Slack's own. */
export function uploadUrl(raw: unknown): URL {
  let url: URL | null = null;
  try {
    url = new URL(String(raw));
  } catch {}
  const host = url?.hostname ?? "";
  const slack = host === "slack.com" || host.endsWith(".slack.com");
  if (!url || url.protocol !== "https:" || !slack || url.username || url.password)
    throw new DeliveryError("blocked", "Slack gave an upload address that isn't Slack's");
  return url;
}

const chunk = (text: string, max: number) => {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += max) out.push(text.slice(i, i + max));
  return out;
};

/** The message as blocks: everything user-supplied is plain text, which Slack never parses. */
export function slackPayload(m: Message, channel: string) {
  const text = messageParts(m)
    .map((p) => p.text)
    .join("\n");
  const plain = (t: string) => ({ type: "plain_text", text: t, emoji: false });
  return {
    channel,
    text: escapeSlack(messageTitle(m)),
    mrkdwn: false,
    parse: "none",
    link_names: false,
    unfurl_links: false,
    unfurl_media: false,
    blocks: [
      { type: "header", text: plain(oneLine(messageTitle(m), 150)) },
      ...chunk(text, 2900)
        .slice(0, 20)
        .map((t) => ({ type: "section", text: plain(t) })),
      ...(m.link
        ? [{ type: "section", text: { type: "mrkdwn", text: `<${m.link}|${LINK_TEXT}>` } }]
        : []),
    ],
  };
}

/** Posts a message, with any files, to one channel. */
export async function sendSlack(
  token: string,
  channel: string,
  message: Message,
  opts: { net: Network; timeoutMs: number; pause?: (ms: number) => Promise<unknown> },
): Promise<{ omitted: string[] }> {
  const c: Client = { token, ...opts };
  const files: { id: string; title: string }[] = [];
  // Upload first, so a file problem is found before anything is posted.
  for (const f of message.data?.files ?? []) {
    const title = oneLine(f.fileName);
    const slot = await call(
      c,
      "files.getUploadURLExternal",
      { filename: title, length: String(f.bytes.byteLength) },
      true,
    );
    const res = await guardedRequest(
      {
        url: uploadUrl(slot.upload_url),
        headers: { "Content-Type": "application/octet-stream" },
        body: f.bytes,
        timeoutMs: c.timeoutMs,
      },
      c.net,
    );
    const bad = statusError(res, retryAfterMs(res.headers["retry-after"]));
    if (bad) throw bad;
    files.push({ id: String(slot.file_id), title });
  }
  const posted = await call(c, "chat.postMessage", slackPayload(message, channel));
  if (!files.length) return { omitted: [] };
  // The message is out, so from here nothing may fail the attempt: a retry would post it again.
  for (let tries = 1; ; tries++) {
    try {
      await call(c, "files.completeUploadExternal", { files, channel_id: String(posted.channel) });
      return { omitted: [] };
    } catch (err) {
      const e = err instanceof DeliveryError ? err : null;
      if (e?.temporary && tries < 3) {
        await (opts.pause ?? Bun.sleep)(Math.min(e.opts.retryAfterMs ?? 2000, 15_000));
        continue;
      }
      await call(c, "chat.postMessage", {
        channel: String(posted.channel),
        thread_ts: String(posted.ts),
        text: "The files couldn't be added. Open the run in QuackUI to get them.",
        mrkdwn: false,
      }).catch(() => {});
      return { omitted: [`The files were left out: ${e?.message ?? "they couldn't be shared"}`] };
    }
  }
}
