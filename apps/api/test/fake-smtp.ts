/** A scriptable SMTP server on loopback: TLS modes, refusals and what was received. */
import net from "node:net";
import tls from "node:tls";
import { SERVER_TLS } from "./fake-network.ts";

export type Mail = { from: string; to: string[]; data: string; secure: boolean; auth: boolean };

export type SmtpScript = {
  /** TLS from the first byte, offered by STARTTLS, or not at all. */
  tls?: "implicit" | "starttls" | "none";
  /** A reply for a command, e.g. "550 no"; null takes the usual one. */
  reply?: (command: string) => string | null;
  /** Never answers. */
  silent?: boolean;
};

export async function fakeSmtp(script: SmtpScript = {}) {
  const mails: Mail[] = [];
  const commands: string[] = [];
  let reply = script.reply;
  const mode = script.tls ?? "none";

  const session = (sock: net.Socket, secure: boolean) => {
    let buf = "";
    let inData = false;
    let mail: Mail = { from: "", to: [], data: "", secure, auth: false };
    const say = (s: string) => sock.write(`${s}\r\n`);
    const onData = (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      for (;;) {
        const i = buf.indexOf("\r\n");
        if (i < 0) return;
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            const custom = reply?.("END");
            if (!custom) mails.push(mail);
            mail = { from: "", to: [], data: "", secure, auth: mail.auth };
            say(custom ?? "250 ok");
          } else mail.data += `${line.startsWith("..") ? line.slice(1) : line}\r\n`;
          continue;
        }
        commands.push(line);
        const c = line.toUpperCase();
        const custom = reply?.(line);
        if (custom) {
          say(custom);
          continue;
        }
        if (c.startsWith("EHLO"))
          say(
            `250-fake\r\n${mode === "starttls" && !secure ? "250-STARTTLS\r\n" : ""}250 AUTH PLAIN LOGIN`,
          );
        else if (c === "STARTTLS") {
          if (mode !== "starttls" || secure) {
            say("502 no");
            continue;
          }
          say("220 go");
          sock.removeListener("data", onData);
          const t = new tls.TLSSocket(sock, { isServer: true, ...SERVER_TLS });
          t.on("error", () => {});
          session(t, true);
          return;
        } else if (c.startsWith("AUTH")) {
          mail.auth = true;
          say("235 ok");
        } else if (c.startsWith("MAIL FROM")) {
          mail.from = /<(.*?)>/.exec(line)?.[1] ?? "";
          say("250 ok");
        } else if (c.startsWith("RCPT TO")) {
          mail.to.push(/<(.*?)>/.exec(line)?.[1] ?? "");
          say("250 ok");
        } else if (c.startsWith("DATA")) {
          inData = true;
          say("354 go");
        } else if (c.startsWith("QUIT")) {
          say("221 bye");
          sock.end();
        } else say("250 ok");
      }
    };
    sock.on("data", onData);
    sock.on("error", () => {});
  };
  const open = (sock: net.Socket) => {
    sock.on("error", () => {});
    if (script.silent) return;
    sock.write("220 secret-banner.internal ESMTP\r\n");
    session(sock, mode === "implicit");
  };
  const server = mode === "implicit" ? tls.createServer(SERVER_TLS, open) : net.createServer(open);
  server.on("tlsClientError", () => {});
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  return {
    port: (server.address() as net.AddressInfo).port,
    mails,
    commands,
    script: (fn: SmtpScript["reply"]) => {
      reply = fn;
    },
    close: () => server.close(),
  };
}

const decodeQp = (s: string) =>
  Buffer.from(
    s
      .replace(/=\r\n/g, "")
      .replace(/=([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16))),
    "latin1",
  ).toString("utf8");

/** A mail's headers (unfolded) and its whole text with transfer encodings undone. */
export function readMail(m: Pick<Mail, "data">) {
  const [head = ""] = m.data.split("\r\n\r\n");
  const headers = head.replace(/\r\n[ \t]+/g, " ").split("\r\n");
  const parts = m.data.split(/\r\n--[^\r\n]+/).map((part) => {
    const at = part.indexOf("\r\n\r\n");
    const h = part.slice(0, at);
    const body = part.slice(at + 4);
    if (/content-transfer-encoding: base64/i.test(h))
      return `${h}\n${Buffer.from(body, "base64").toString("utf8")}`;
    if (/content-transfer-encoding: quoted-printable/i.test(h)) return `${h}\n${decodeQp(body)}`;
    return part;
  });
  const attachments = [...m.data.matchAll(/filename="?([^"\r\n;]+)"?/g)].map((x) => x[1] as string);
  return { headers, text: parts.join("\n"), attachments: [...new Set(attachments)] };
}
