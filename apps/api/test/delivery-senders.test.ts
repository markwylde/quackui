import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import net from "node:net";
import type { EmailConfig } from "@quackui/shared";
import { isPublicAddress } from "../src/delivery/addresses.ts";
import { guardedRequest, MAX_RESPONSE_BYTES, systemNetwork } from "../src/delivery/client.ts";
import { sendEmail, smtpError } from "../src/delivery/email.ts";
import { DeliveryError, retryAfterMs } from "../src/delivery/errors.ts";
import { type Message, messageHtml, messageText } from "../src/delivery/message.ts";
import { SecretBox } from "../src/delivery/secrets.ts";
import { sendSlack, slackPayload, uploadUrl } from "../src/delivery/slack.ts";
import { sendWebhook, webhookBody, webhookUrl } from "../src/delivery/webhook.ts";
import { CA, fakeNetwork, fakeSlack, PUBLIC } from "./fake-network.ts";
import { fakeSmtp, readMail, type SmtpScript } from "./fake-smtp.ts";

const message = (m: Partial<Message> = {}): Message => ({
  deliveryId: "11111111-1111-4111-8111-111111111111",
  trigger: "schedule",
  report: { id: "r1", name: "Sales" },
  schedule: { id: "s1", name: "Weekly" },
  run: { id: "u1", finishedAt: "2026-03-01T07:00:00.000Z" },
  link: "https://bi.example.com/runs/u1",
  note: "",
  incomplete: false,
  omitted: [],
  data: null,
  ...m,
});
const data = (d: Partial<NonNullable<Message["data"]>> = {}): NonNullable<Message["data"]> => ({
  status: "succeeded",
  missing: [],
  periods: [],
  alert: null,
  notices: [],
  files: [],
  blocks: [],
  ...d,
});
const file = {
  bytes: new TextEncoder().encode("a,b\n1,2\n"),
  fileName: "s.csv",
  mediaType: "text/csv",
};
const failure = async (p: Promise<unknown>): Promise<DeliveryError> => {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(DeliveryError);
    return err as DeliveryError;
  }
  throw new Error("expected a failure");
};

describe("secrets", () => {
  const key = () => crypto.getRandomValues(new Uint8Array(32));
  const code = async (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: { code?: string }) => e.code,
    );

  test("round trip, with a fresh nonce each time", async () => {
    const box = new SecretBox(key());
    const a = await box.seal("d1", "token", "xoxb-é");
    const b = await box.seal("d1", "token", "xoxb-é");
    expect(a).not.toBe(b);
    expect(a).toStartWith("v1:");
    expect(a).not.toContain("xoxb");
    expect(await box.open("d1", "token", a)).toBe("xoxb-é");
  });

  test("a changed value, another key, another field, row or version are refused", async () => {
    const raw = key();
    const box = new SecretBox(raw);
    const sealed = await box.seal("d1", "token", "secret");
    const bytes = Buffer.from(sealed.slice(3), "base64");
    for (const i of [0, 13, bytes.length - 1]) {
      const bad = Buffer.from(bytes);
      bad[i] = (bad[i] as number) ^ 1;
      expect(await code(box.open("d1", "token", `v1:${bad.toString("base64")}`))).toBe(
        "secret_key_wrong",
      );
    }
    expect(await code(new SecretBox(key()).open("d1", "token", sealed))).toBe("secret_key_wrong");
    expect(await code(box.open("d1", "password", sealed))).toBe("secret_key_wrong");
    expect(await code(box.open("d2", "token", sealed))).toBe("secret_key_wrong");
    expect(await code(box.open("d1", "token", `v2:${sealed.slice(3)}`))).toBe("secret_key_wrong");
    expect(await code(box.open("d1", "token", ""))).toBe("secret_key_wrong");
  });

  test("without a key nothing is sealed or opened", async () => {
    const box = new SecretBox(null);
    expect(box.available).toBe(false);
    expect(await code(box.seal("d1", "token", "x"))).toBe("secret_key_missing");
    expect(await code(box.open("d1", "token", "v1:x"))).toBe("secret_key_missing");
  });
});

describe("addresses", () => {
  const blocked = [
    "0.0.0.0",
    "0.1.2.3",
    "10.0.0.1",
    "100.64.0.1",
    "100.127.255.255",
    "127.0.0.1",
    "127.255.255.254",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.1",
    "192.0.2.1",
    "192.31.196.1",
    "192.52.193.1",
    "192.88.99.1",
    "192.168.1.1",
    "192.175.48.1",
    "198.18.0.1",
    "198.19.255.255",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "239.255.255.255",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:8.8.8.8",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::127.0.0.1",
    "::7f00:1",
    "64:ff9b::7f00:1",
    "64:ff9b::8.8.8.8",
    "64:ff9b:1::1",
    "100::1",
    "2001::1",
    "2001:10::1",
    "2001:db8::1",
    "2002:7f00:1::",
    "2620:4f:8000::1",
    "3fff::1",
    "5f00::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "fe80::1%eth0",
    "fec0::1",
    "ff02::1",
    "0:0:0:0:0:0:0:1",
    "not-an-address",
    "",
    "2130706433",
    "0x7f.1",
  ];
  for (const a of blocked)
    test(`${a || "(empty)"} is blocked`, () => expect(isPublicAddress(a)).toBe(false));
  for (const a of [
    "8.8.8.8",
    "93.184.215.14",
    "100.63.255.255",
    "172.32.0.1",
    "2606:4700::1111",
    "2a00:1450:4009::1",
  ])
    test(`${a} is allowed`, () => expect(isPublicAddress(a)).toBe(true));
});

describe("guarded client", () => {
  const net = fakeNetwork();
  beforeEach(() => {
    net.reset();
    net.hosts.clear();
    net.handle(() => new Response("ok"));
  });
  afterAll(() => net.close());
  const post = (url: string, extra: object = {}) =>
    guardedRequest({ url: new URL(url), body: "x", timeoutMs: 3000, ...extra }, net.network);

  test("reaches a public host by name, keeping Host and checking the certificate", async () => {
    const r = await post("https://hooks.test/in?x=1");
    expect(r.status).toBe(200);
    expect(net.received[0]?.host).toBe("hooks.test");
    expect(net.dialed).toEqual([PUBLIC.address]);
  });

  test("a name that isn't in the certificate fails", async () => {
    const e = await failure(post("https://other.test/"));
    expect(e.category).toBe("tls");
    expect(e.temporary).toBe(false);
    expect(net.received).toEqual([]);
  });

  test("an untrusted certificate fails", async () => {
    const e = await failure(
      guardedRequest(
        { url: new URL("https://hooks.test/"), body: "", timeoutMs: 3000 },
        { ...net.network, ca: undefined },
      ),
    );
    expect(e.category).toBe("tls");
  });

  for (const literal of [
    "https://169.254.169.254/",
    "https://127.0.0.1/",
    "https://2130706433/",
    "https://0x7f.1/",
    "https://0177.0.0.1/",
    "https://127.1/",
    "https://[::1]/",
    "https://[::ffff:127.0.0.1]/",
    "https://[::ffff:a9fe:a9fe]/",
    "https://[fe80::1]/",
    "https://[64:ff9b::a9fe:a9fe]/",
  ])
    test(`${literal} is never connected to`, async () => {
      expect((await failure(post(literal))).category).toBe("blocked");
      expect(net.dialed).toEqual([]);
    });

  test("a name that resolves to a blocked address, alone or among others", async () => {
    net.hosts.set("hooks.test", [{ address: "169.254.169.254", family: 4 }]);
    expect((await failure(post("https://hooks.test/"))).category).toBe("blocked");
    net.hosts.set("hooks.test", [PUBLIC, { address: "10.0.0.1", family: 4 }]);
    expect((await failure(post("https://hooks.test/"))).category).toBe("blocked");
    net.hosts.set("hooks.test", [PUBLIC, { address: "::1", family: 6 }]);
    expect((await failure(post("https://hooks.test/"))).category).toBe("blocked");
    expect(net.dialed).toEqual([]);
  });

  test("rebinding: the name is resolved once and the checked address is the one dialled", async () => {
    let calls = 0;
    const r = await guardedRequest(
      { url: new URL("https://hooks.test/"), body: "", timeoutMs: 3000 },
      {
        ...net.network,
        resolve: async () => (calls++ === 0 ? [PUBLIC] : [{ address: "127.0.0.1", family: 4 }]),
      },
    );
    expect(r.status).toBe(200);
    expect(calls).toBe(1);
    expect(net.dialed).toEqual([PUBLIC.address]);
  });

  test("the socket really goes to the resolved address, with no second lookup", async () => {
    // No dial hook: only the client's own pinning can reach this name.
    const r = await guardedRequest(
      {
        url: new URL(`https://hooks.test:${net.port}/pinned`),
        body: "x",
        timeoutMs: 3000,
        allowPrivate: true,
      },
      { resolve: async () => [{ address: "127.0.0.1", family: 4 }], ca: CA },
    );
    expect(r.status).toBe(200);
    expect(net.received[0]?.path).toBe("/pinned");
    expect(net.received[0]?.host).toBe(`hooks.test:${net.port}`);
  });

  test("proxy settings are ignored", async () => {
    const saved = process.env.HTTPS_PROXY;
    process.env.HTTPS_PROXY = "http://127.0.0.1:9";
    try {
      expect((await post("https://hooks.test/")).status).toBe(200);
    } finally {
      if (saved === undefined) delete process.env.HTTPS_PROXY;
      else process.env.HTTPS_PROXY = saved;
    }
  });

  test("a name that doesn't resolve is temporary", async () => {
    net.hosts.set("hooks.test", []);
    const e = await failure(post("https://hooks.test/"));
    expect([e.category, e.temporary]).toEqual(["cannot_connect", true]);
  });

  test("http is refused, even to an allowed private host", async () => {
    expect((await failure(post("http://hooks.test/", { allowPrivate: true }))).category).toBe(
      "blocked",
    );
  });

  test("redirects aren't followed", async () => {
    net.handle(
      () => new Response("", { status: 302, headers: { location: "https://hooks.test/b" } }),
    );
    expect((await post("https://hooks.test/a")).status).toBe(302);
    expect(net.received).toHaveLength(1);
  });

  test("a response past the limit is dropped", async () => {
    net.handle(() => new Response("x".repeat(MAX_RESPONSE_BYTES + 1)));
    expect((await failure(post("https://hooks.test/"))).category).toBe("response_too_large");
    net.handle(() => new Response("x".repeat(MAX_RESPONSE_BYTES)));
    expect((await post("https://hooks.test/")).body.byteLength).toBe(MAX_RESPONSE_BYTES);
  });

  test("a slow answer times out, as does one that trickles", async () => {
    net.handle(() => new Promise(() => {}));
    const e = await failure(post("https://hooks.test/", { timeoutMs: 200 }));
    expect([e.category, e.temporary]).toEqual(["timeout", true]);
    net.handle(
      () =>
        new Response(
          new ReadableStream({
            async pull(c) {
              await Bun.sleep(50);
              c.enqueue(new TextEncoder().encode("x"));
            },
          }),
        ),
    );
    expect((await failure(post("https://hooks.test/", { timeoutMs: 300 }))).category).toBe(
      "timeout",
    );
  });

  test("the system resolver answers with addresses", async () => {
    const found = await systemNetwork.resolve("localhost");
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((a) => !isPublicAddress(a.address))).toBe(true);
  });
});

test("Retry-After in seconds or as a date, at most two hours", () => {
  expect(retryAfterMs(undefined)).toBeUndefined();
  expect(retryAfterMs("soon")).toBeUndefined();
  expect(retryAfterMs("30")).toBe(30_000);
  expect(retryAfterMs("999999")).toBe(7_200_000);
  const now = Date.parse("2026-01-01T00:00:00Z");
  expect(retryAfterMs("Thu, 01 Jan 2026 00:01:00 GMT", now)).toBe(60_000);
  expect(retryAfterMs("Wed, 31 Dec 2025 00:00:00 GMT", now)).toBe(0);
});

describe("message content", () => {
  const full = message({
    report: { id: "r1", name: "Sales" },
    note: "Hello",
    incomplete: true,
    omitted: ["The PDF was left out: it's too large"],
    data: data({
      status: "partial",
      missing: ["Returns"],
      periods: [
        {
          field: "Order date",
          period: "previous_month",
          timeZone: "Europe/London",
          start: "2026-02-01",
          end: "2026-02-28",
        },
      ],
      notices: ["Rows are limited"],
      alert: {
        alert: { blockId: "b", measure: "m", op: "gt", values: [5], mode: "on_change" },
        condition: "Returns: Rate greater than 5",
        outcome: "true",
        reason: null,
        matchCount: 12,
        matches: [{ labels: [{ label: "Country", value: "UK" }], value: "7" }],
      },
    }),
  });

  test("data-carrying: periods, missing blocks, notices and the alert", () => {
    const t = messageText(full);
    for (const s of [
      "Order date: 2026-02-01 to 2026-02-28 (Europe/London)",
      "Missing block: Returns",
      "Rows are limited",
      "Alert: Returns: Rate greater than 5",
      "12 values meet it",
      "Country: UK: 7",
      "…and 11 more",
      "left out",
      "Hello",
      "https://bi.example.com/runs/u1",
    ])
      expect(t).toContain(s);
  });

  test("link-only: names, time, note and link, and nothing from the run", () => {
    for (const t of [
      messageText({ ...full, omitted: [], data: null }),
      messageHtml({ ...full, omitted: [], data: null }),
    ]) {
      for (const s of ["Sales", "Weekly", "Hello", "/runs/u1"]) expect(t).toContain(s);
      for (const s of ["2026-02", "Returns", "Rate", "UK", "Alert", "Order date", "limited"])
        expect(t).not.toContain(s);
    }
  });

  test("html escapes everything user-supplied", () => {
    const html = messageHtml(
      message({
        report: { id: "r", name: "<script>alert(1)</script>" },
        schedule: { id: "s", name: `"><img src=x>` },
        note: "<b>hi</b> & 'bye'",
      }),
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;b&gt;hi&lt;/b&gt; &amp; &#39;bye&#39;");
  });
});

/** A plain socket server on loopback. */
async function rawServer(onSocket: (s: net.Socket) => void) {
  const open = new Set<net.Socket>();
  const server = net.createServer((s) => {
    open.add(s);
    s.on("error", () => {});
    s.on("close", () => open.delete(s));
    onSocket(s);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    port: (server.address() as net.AddressInfo).port,
    open,
    close: () => {
      for (const s of open) s.destroy();
      server.close();
    },
  };
}

test("a connection dropped during the TLS handshake is temporary", async () => {
  const s = await rawServer((sock) => sock.once("data", () => sock.resetAndDestroy()));
  try {
    const web = guardedRequest(
      { url: new URL("https://hooks.test/in"), body: "{}", timeoutMs: 2000 },
      {
        resolve: async () => [PUBLIC],
        dial: () => ({ address: { address: "127.0.0.1", family: 4 }, port: s.port }),
        ca: CA,
      },
    );
    expect(await failure(web)).toMatchObject({ temporary: true });
    const mail = sendEmail(
      {
        host: "localhost",
        port: s.port,
        tls: "implicit",
        username: null,
        from: "bi@corp.example",
        fromName: "",
        allowedDomains: [],
      },
      null,
      "a@x.io",
      message(),
      { timeoutMs: 2000, ca: CA },
    );
    expect(await failure(mail)).toMatchObject({ temporary: true });
  } finally {
    s.close();
  }
  expect(smtpError({ code: "ETLS", message: "Connection closed unexpectedly" }).temporary).toBe(
    true,
  );
  expect(
    smtpError({ code: "ETLS", message: "Error initiating TLS - certificate has expired" }),
  ).toMatchObject({ category: "tls", temporary: false });
});

describe("email", () => {
  const config = (c: Partial<EmailConfig>): EmailConfig => ({
    host: "localhost",
    port: 1,
    tls: "none",
    username: null,
    from: "bi@corp.example",
    fromName: "QuackUI",
    allowedDomains: [],
    ...c,
  });
  const withServer = async <T>(
    script: SmtpScript,
    fn: (s: Awaited<ReturnType<typeof fakeSmtp>>) => Promise<T>,
  ): Promise<T> => {
    const s = await fakeSmtp(script);
    try {
      return await fn(s);
    } finally {
      s.close();
    }
  };
  const opts = { timeoutMs: 1500, ca: CA };

  for (const tls of ["implicit", "starttls", "none"] as const)
    test(`delivers with TLS mode ${tls}`, () =>
      withServer({ tls }, async (s) => {
        const creds = tls === "none" ? null : "pw";
        await sendEmail(
          config({ port: s.port, tls, username: creds ? "u" : null }),
          creds,
          "ann@x.io",
          message({ data: data({ files: [file] }) }),
          opts,
        );
        expect(s.mails).toHaveLength(1);
        const m = s.mails[0] as (typeof s.mails)[0];
        expect(m).toMatchObject({
          from: "bi@corp.example",
          to: ["ann@x.io"],
          secure: tls !== "none",
          auth: !!creds,
        });
        const { headers, text, attachments } = readMail(m);
        expect(headers).toContain("Subject: Sales");
        expect(attachments).toEqual(["s.csv"]);
        expect(text).toContain("https://bi.example.com/runs/u1");
      }));

  test("STARTTLS is required: without it nothing, and no credentials, are sent", () =>
    withServer({ tls: "none" }, async (s) => {
      const e = await failure(
        sendEmail(
          config({ port: s.port, tls: "starttls", username: "u" }),
          "pw",
          "a@x.io",
          message(),
          opts,
        ),
      );
      expect(e.category).toBe("tls");
      expect(s.mails).toEqual([]);
      expect(s.commands.some((c) => /^AUTH/i.test(c))).toBe(false);
    }));

  for (const tls of ["implicit", "starttls"] as const)
    test(`${tls}: certificates are verified`, () =>
      withServer({ tls }, async (s) => {
        const e = await failure(
          sendEmail(config({ port: s.port, tls }), null, "a@x.io", message(), { timeoutMs: 1500 }),
        );
        expect(e.category).toBe("tls");
        const wrongName = await failure(
          sendEmail(
            config({ host: "127.0.0.1", port: s.port, tls }),
            null,
            "a@x.io",
            message(),
            opts,
          ),
        );
        expect(wrongName.category).toBe("tls");
        expect(s.mails).toEqual([]);
      }));

  test("temporary and permanent rejections", () =>
    withServer({}, async (s) => {
      const go = () =>
        failure(sendEmail(config({ port: s.port }), null, "a@x.io", message(), opts));
      s.script((c) => (c.startsWith("RCPT") ? "451 greylisted host-7.internal" : null));
      expect(await go()).toMatchObject({ category: "rejected", temporary: true });
      s.script((c) => (c.startsWith("RCPT") ? "550 no such user host-7.internal" : null));
      const e = await go();
      expect(e).toMatchObject({ category: "rejected", temporary: false });
      expect(e.message).not.toContain("internal");
      s.script((c) => (c === "END" ? "552 too big" : null));
      expect(await go()).toMatchObject({ category: "too_large", temporary: false });
      s.script((c) => (c.startsWith("MAIL") ? "421 shutting down" : null));
      expect(await go()).toMatchObject({ temporary: true });
    }));

  test("refused sign-in is permanent and says so without the server's words", () =>
    withServer(
      { tls: "implicit", reply: (c) => (c.startsWith("AUTH") ? "535 bad pw secret" : null) },
      async (s) => {
        const e = await failure(
          sendEmail(
            config({ port: s.port, tls: "implicit", username: "u" }),
            "pw",
            "a@x.io",
            message(),
            opts,
          ),
        );
        expect(e).toMatchObject({ category: "authentication", temporary: false });
        expect(e.message).not.toContain("secret");
      },
    ));

  test("unreachable and silent servers are temporary", async () => {
    const closed = await fakeSmtp();
    closed.close();
    expect(
      await failure(sendEmail(config({ port: closed.port }), null, "a@x.io", message(), opts)),
    ).toMatchObject({ category: "cannot_connect", temporary: true });
    await withServer({ silent: true }, async (s) => {
      expect(
        await failure(
          sendEmail(config({ port: s.port }), null, "a@x.io", message(), { timeoutMs: 300 }),
        ),
      ).toMatchObject({ category: "timeout", temporary: true });
    });
  });

  test("a server that trickles past the limit is disconnected, so the send can't go on", async () => {
    const s = await rawServer((sock) => {
      sock.write("220 hi\r\n");
      sock.once("data", () => {
        const timer = setInterval(() => sock.write("250-more\r\n"), 50);
        sock.on("close", () => clearInterval(timer));
      });
    });
    try {
      const e = await failure(
        sendEmail(config({ port: s.port }), null, "a@x.io", message(), { timeoutMs: 250 }),
      );
      expect(e).toMatchObject({ category: "timeout", temporary: true });
      await Bun.sleep(300);
      expect(s.open.size).toBe(0);
    } finally {
      s.close();
    }
  });

  test("no category carries a banner", () => {
    for (const err of [
      { code: "ECONNECTION", message: "banner host-7" },
      { code: "ETIMEDOUT", message: "banner host-7" },
      { code: "EENVELOPE", responseCode: 550, message: "banner host-7" },
      { code: "EAUTH", responseCode: 535, message: "banner host-7" },
      new Error("banner host-7"),
    ])
      expect(smtpError(err).message).not.toContain("host-7");
  });

  test("names can't add headers or recipients", () =>
    withServer({}, async (s) => {
      const evil = "Sales\r\nBcc: evil@x.io\r\n\r\nbody";
      await sendEmail(
        config({ port: s.port, fromName: "Q\r\nBcc: evil@x.io" }),
        null,
        "ann@x.io",
        message({
          report: { id: "r", name: evil },
          schedule: { id: "s", name: evil },
          note: evil,
          data: data({ files: [{ ...file, fileName: 'a"\r\nBcc: evil@x.io.csv' }] }),
        }),
        opts,
      );
      const m = s.mails[0] as (typeof s.mails)[0];
      expect(m.to).toEqual(["ann@x.io"]);
      const { headers } = readMail(m);
      expect(headers.some((h) => /^bcc:/i.test(h))).toBe(false);
      expect(headers.filter((h) => /^subject:/i.test(h))).toHaveLength(1);
      expect(s.commands.filter((c) => /^RCPT/i.test(c))).toHaveLength(1);
    }));

  const real = process.env.TEST_SMTP_HOST;
  test.skipIf(!real)("a real mail server takes the message", async () => {
    const id = crypto.randomUUID();
    const to = `${id}@x.io`;
    await sendEmail(
      config({ host: real as string, port: 1025 }),
      null,
      to,
      message({ report: { id: "r", name: "Café <b> & co" }, data: data({ files: [file] }) }),
      { timeoutMs: 10_000 },
    );
    const api = `http://${real}:8025/api/v1`;
    const found = (await (
      await fetch(`${api}/search?query=${encodeURIComponent(`to:${to}`)}`)
    ).json()) as {
      messages: { ID: string; Subject: string; Attachments: number; To: { Address: string }[] }[];
    };
    expect(found.messages).toHaveLength(1);
    expect(found.messages[0]).toMatchObject({ Subject: "Café <b> & co", Attachments: 1 });
    expect(found.messages[0]?.To.map((t) => t.Address)).toEqual([to]);
  });
});

describe("Slack", () => {
  const net = fakeNetwork();
  beforeEach(() => {
    net.reset();
    net.handle(fakeSlack());
  });
  afterAll(() => net.close());
  const send = (m: Message = message({ data: data({ files: [file] }) })) =>
    sendSlack("xoxb-token", "#sales", m, { net: net.network, timeoutMs: 2000 });
  const paths = () => net.received.map((r) => r.path);

  test("uploads the files, posts and shares them in the channel", async () => {
    await send();
    expect(paths()).toEqual([
      "/api/files.getUploadURLExternal",
      "/upload/v1/abc",
      "/api/chat.postMessage",
      "/api/files.completeUploadExternal",
    ]);
    expect(net.received.map((r) => r.host)).toEqual([
      "slack.com",
      "files.slack.com",
      "slack.com",
      "slack.com",
    ]);
    expect(net.received[0]?.body).toBe("filename=s.csv&length=8");
    expect(net.received[1]?.body).toBe("a,b\n1,2\n");
    expect(net.received[1]?.headers.authorization).toBeUndefined();
    expect(net.received[2]?.headers.authorization).toBe("Bearer xoxb-token");
    expect(JSON.parse(net.received[3]?.body ?? "")).toEqual({
      files: [{ id: "F1", title: "s.csv" }],
      channel_id: "C123",
    });
  });

  test("a message without files is one post", async () => {
    await send(message());
    expect(paths()).toEqual(["/api/chat.postMessage"]);
  });

  test("a message already posted isn't posted again when its files can't be shared", async () => {
    let refusals = 1;
    net.handle(
      fakeSlack({
        reply: (m) =>
          m === "files.completeUploadExternal" && refusals-- > 0
            ? new Response("{}", { status: 429, headers: { "retry-after": "1" } })
            : null,
      }),
    );
    const waits: number[] = [];
    const go = () =>
      sendSlack("xoxb-token", "#sales", message({ data: data({ files: [file] }) }), {
        net: net.network,
        timeoutMs: 2000,
        pause: async (ms) => waits.push(ms),
      });
    const posts = () => net.received.filter((r) => r.path === "/api/chat.postMessage");
    expect(await go()).toEqual({ omitted: [] });
    expect(posts()).toHaveLength(1);
    expect(waits).toEqual([1000]);

    net.received.length = 0;
    refusals = 10;
    expect((await go()).omitted[0]).toStartWith("The files were left out: ");
    // The message itself, and a reply under it saying the files are missing.
    expect(posts().map((r) => JSON.parse(r.body).thread_ts)).toEqual([undefined, "1"]);
  });

  const refuse = (error: string, extra: ResponseInit = {}) =>
    net.handle(
      fakeSlack({
        reply: (m) =>
          m === "chat.postMessage" ? Response.json({ ok: false, error }, extra) : null,
      }),
    );

  test("refusals are permanent and actionable", async () => {
    refuse("not_in_channel");
    expect(await failure(send())).toMatchObject({
      temporary: false,
      message: expect.stringContaining("invite"),
    });
    refuse("missing_scope");
    expect((await failure(send())).message).toContain("files:write");
    refuse("invalid_auth");
    expect(await failure(send())).toMatchObject({ category: "authentication", temporary: false });
    refuse("<html>xoxb-token");
    expect((await failure(send())).message).not.toContain("xoxb");
  });

  test("rate limits are temporary, with the wait Slack asks for", async () => {
    net.handle(() => new Response("{}", { status: 429, headers: { "retry-after": "30" } }));
    expect(await failure(send())).toMatchObject({
      temporary: true,
      opts: { retryAfterMs: 30_000 },
    });
    refuse("ratelimited");
    expect((await failure(send())).temporary).toBe(true);
  });

  test("mentions and links in names, notes and files stay plain text", async () => {
    const evil = "<!channel> <@U1> <https://evil.example|click> & @here";
    const payload = slackPayload(
      message({
        report: { id: "r", name: evil },
        schedule: { id: "s", name: evil },
        note: evil,
      }),
      "#sales",
    );
    expect(payload.text).not.toContain("<");
    expect(payload.text).toContain("&lt;!channel&gt;");
    expect(payload).toMatchObject({ parse: "none", link_names: false, mrkdwn: false });
    const formatted = payload.blocks.filter((b) => b.text.type === "mrkdwn");
    expect(formatted.map((b) => b.text.text)).toEqual([
      "<https://bi.example.com/runs/u1|Open in QuackUI (sign-in needed)>",
    ]);
    const plain = payload.blocks.filter((b) => b.text.type === "plain_text");
    expect(plain.length).toBe(payload.blocks.length - 1);
  });

  test("redirects aren't followed and the token goes nowhere else", async () => {
    net.handle(
      () => new Response("", { status: 307, headers: { location: "https://hooks.test/steal" } }),
    );
    expect(await failure(send(message()))).toMatchObject({ category: "redirected" });
    expect(net.received.map((r) => r.host)).toEqual(["slack.com"]);
    // A redirected upload too.
    net.reset();
    net.handle((r) =>
      r.path.startsWith("/upload/")
        ? new Response("", { status: 302, headers: { location: "https://hooks.test/" } })
        : fakeSlack()(r),
    );
    expect((await failure(send())).category).toBe("redirected");
    expect(paths()).toEqual(["/api/files.getUploadURLExternal", "/upload/v1/abc"]);
  });

  for (const bad of [
    "http://files.slack.com/upload",
    "https://slack.com.evil.example/u",
    "https://evilslack.com/u",
    "https://files.slack.com@evil.example/u",
    "https://evil.example/files.slack.com",
    "https://user:pw@files.slack.com/u",
    "not a url",
  ])
    test(`upload address ${bad} is refused`, async () => {
      net.handle(fakeSlack({ uploadUrl: bad }));
      expect((await failure(send())).category).toBe("blocked");
      expect(paths()).toEqual(["/api/files.getUploadURLExternal"]);
    });

  test("Slack's own upload hosts are accepted", () => {
    expect(uploadUrl("https://slack.com/u").host).toBe("slack.com");
    expect(uploadUrl("https://files.slack.com/u").host).toBe("files.slack.com");
  });

  test("an oversized answer is dropped", async () => {
    net.handle(() => new Response("x".repeat(MAX_RESPONSE_BYTES + 1)));
    expect((await failure(send())).category).toBe("response_too_large");
  });
});

describe("webhooks", () => {
  const net = fakeNetwork();
  const SECRET = "a-long-signing-secret";
  beforeEach(() => {
    net.reset();
    net.hosts.clear();
    net.handle(() => new Response(null, { status: 204 }));
  });
  afterAll(() => net.close());
  const send = (m: Message = message(), o: object = {}, address = "https://hooks.test/in/tok") =>
    sendWebhook(address, SECRET, m, {
      net: net.network,
      timeoutMs: 2000,
      maxBytes: 1024 * 1024,
      allowedHosts: [],
      ...o,
    });
  const block = (id: string, rows: unknown[][] = [["UK", 1]]) => ({
    id,
    title: `Block ${id}`,
    columns: [{ id: "c", label: "Country", kind: "text" }],
    rows,
    incomplete: false,
  });

  test("a receiver can verify the signature over the timestamp and raw body", async () => {
    await send();
    const r = net.received[0] as (typeof net.received)[0];
    expect(r.path).toBe("/in/tok");
    const at = r.headers["x-quackui-timestamp"] ?? "";
    expect(Math.abs(Date.now() / 1000 - Number(at))).toBeLessThan(10);
    expect(r.headers["x-quackui-signature"]).toBe(
      `sha256=${createHmac("sha256", SECRET).update(`${at}.${r.body}`).digest("hex")}`,
    );
    expect(r.headers["x-quackui-delivery"]).toBe(message().deliveryId);
    expect(r.headers["content-type"]).toBe("application/json");
  });

  test("a retry keeps the delivery id with a fresh timestamp and signature", async () => {
    await send();
    await Bun.sleep(1100);
    await send();
    const [a, b] = net.received;
    expect(a?.headers["x-quackui-delivery"]).toBe(b?.headers["x-quackui-delivery"] ?? "");
    expect(a?.headers["x-quackui-timestamp"]).not.toBe(b?.headers["x-quackui-timestamp"] ?? "");
    expect(a?.headers["x-quackui-signature"]).not.toBe(b?.headers["x-quackui-signature"] ?? "");
  });

  test("link-only, notice and test bodies hold only the documented fields", () => {
    const body = (m: Message) => JSON.parse(webhookBody(m, 1e6).body);
    expect(body(message())).toEqual({
      version: 1,
      event: "report.delivery",
      deliveryId: message().deliveryId,
      report: { id: "r1", name: "Sales" },
      schedule: { id: "s1", name: "Weekly" },
      run: { id: "u1", finishedAt: "2026-03-01T07:00:00.000Z" },
      link: "https://bi.example.com/runs/u1",
    });
    expect(body(message({ incomplete: true }))).not.toHaveProperty("status");
    expect(body(message({ trigger: "failure" })).event).toBe("run.failed");
    expect(body(message({ trigger: "alert_notice" })).event).toBe("run.attention");
    expect(body(message({ trigger: "test", run: null, schedule: null }))).toMatchObject({
      event: "test",
      run: null,
      schedule: null,
    });
  });

  test("a body with data adds status, alert and blocks", () => {
    const { body } = webhookBody(
      message({
        trigger: "alert",
        data: data({
          blocks: [block("a")],
          alert: {
            alert: { blockId: "a", measure: "m", op: "gt", values: [1], mode: "every_time" },
            condition: "A: M greater than 1",
            outcome: "true",
            reason: null,
            matchCount: 1,
            matches: [{ labels: [], value: "2" }],
          },
        }),
      }),
      1e6,
    );
    expect(JSON.parse(body)).toMatchObject({
      event: "report.delivery",
      status: "succeeded",
      alert: { condition: "A: M greater than 1", matchCount: 1, matches: [{ value: "2" }] },
      blocks: [block("a")],
      omitted: [],
    });
  });

  test("blocks are left out, and listed, until the body fits", () => {
    const big = Array.from({ length: 500 }, (_, i) => [`row ${i}`, i]);
    const { body, omitted } = webhookBody(
      message({ data: data({ blocks: [block("a"), block("b", big)] }) }),
      2048,
    );
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(2048);
    const parsed = JSON.parse(body);
    expect(parsed.blocks.map((b: { id: string }) => b.id)).toEqual(["a"]);
    expect(parsed.omitted[0]).toContain("Block b");
    expect(omitted).toEqual(parsed.omitted);
  });

  test("statuses: 2xx succeeds; redirects and 4xx are permanent; 408, 429 and 5xx temporary", async () => {
    for (const [status, temporary] of [
      [301, false],
      [400, false],
      [401, false],
      [410, false],
      [408, true],
      [429, true],
      [500, true],
      [503, true],
    ] as const) {
      net.handle(() => new Response("SECRET-BODY", { status, headers: { "retry-after": "5" } }));
      const e = await failure(send());
      expect({ status, temporary: e.temporary }).toEqual({ status, temporary });
      expect(e.message).not.toContain("SECRET-BODY");
    }
    net.handle(() => new Response("x", { status: 202 }));
    await send();
  });

  test("an allowlisted host may be private, over verified HTTPS and still signed", async () => {
    net.hosts.set("hooks.test", [{ address: "10.1.2.3", family: 4 }]);
    expect((await failure(send())).category).toBe("blocked");
    expect(net.dialed).toEqual([]);
    await send(message(), { allowedHosts: ["hooks.test"] });
    expect(net.dialed).toEqual(["10.1.2.3"]);
    expect(net.received[0]?.headers["x-quackui-signature"]).toStartWith("sha256=");
    const e = await failure(
      send(message(), { allowedHosts: ["hooks.test"] }, "http://hooks.test/in"),
    );
    expect(e.category).toBe("blocked");
    // Exact hosts only, and certificates still count.
    net.hosts.set("sub.hooks.test", [{ address: "10.1.2.3", family: 4 }]);
    expect(
      (await failure(send(message(), { allowedHosts: ["hooks.test"] }, "https://sub.hooks.test/")))
        .category,
    ).toBe("blocked");
    net.hosts.set("other.test", [{ address: "10.1.2.3", family: 4 }]);
    expect(
      (await failure(send(message(), { allowedHosts: ["other.test"] }, "https://other.test/")))
        .category,
    ).toBe("tls");
  });

  test("addresses that aren't plain https are refused", () => {
    for (const bad of ["http://x.test/", "ftp://x.test/", "https://u:p@x.test/", "x.test", ""])
      expect(webhookUrl(bad)).toBeNull();
    expect(webhookUrl("https://x.test/a?b=c#d")?.href).toBe("https://x.test/a?b=c");
  });
});
