/**
 * The one HTTP client Slack and webhook sends use (design D7): HTTPS with certificate checks, no
 * redirects, a time limit, a response limit, and only globally routable addresses. The address
 * that was checked is the one connected to: `node:https` gets it through `lookup`, so nothing
 * resolves the name again, and the name still decides TLS and `Host`.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import https from "node:https";
import { isIP } from "node:net";
import { isPublicAddress } from "./addresses.ts";
import { DeliveryError } from "./errors.ts";

export const MAX_RESPONSE_BYTES = 256 * 1024;

export type Address = { address: string; family: 4 | 6 };

/** How the outside world is reached; tests replace parts of it. */
export type Network = {
  resolve: (host: string) => Promise<Address[]>;
  /** Extra trusted certificates (tests). */
  ca?: string;
  /** Where a checked address is really dialled. Tests point it at a local server. */
  dial?: (address: Address, port: number) => { address: Address; port: number };
};

export const systemNetwork: Network = {
  resolve: async (host) =>
    (await dnsLookup(host, { all: true, verbatim: true })).map((a) => ({
      address: a.address,
      family: a.family === 6 ? 6 : 4,
    })),
};

export type GuardedRequest = {
  url: URL;
  headers?: Record<string, string>;
  body: Uint8Array | string;
  timeoutMs: number;
  /** Allows private addresses (an allowlisted webhook host). HTTPS is always required. */
  allowPrivate?: boolean;
};

export type GuardedResponse = {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
};

const TLS_ERROR = /CERT|SSL|TLS|UNABLE_TO_(VERIFY|GET)|SELF_SIGNED|ALTNAME|certificate|handshake/i;

const NETWORK_ERROR =
  /ECONNRESET|ECONNREFUSED|ECONNABORTED|EPIPE|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|disconnected before|socket hang up|closed unexpectedly|connection (was )?closed|timed? ?out/i;

/** The connection went away, which another try may solve, whatever it was doing at the time. */
export const isNetworkFailure = (err: unknown) => {
  const e = err as { code?: string; message?: string };
  return NETWORK_ERROR.test(`${e?.code ?? ""} ${e?.message ?? ""}`);
};

export const isTlsFailure = (err: unknown) => {
  if (isNetworkFailure(err)) return false;
  const e = err as { code?: string; message?: string };
  return TLS_ERROR.test(`${e?.code ?? ""} ${e?.message ?? ""}`);
};

const cannotConnect = (message: string) =>
  new DeliveryError("cannot_connect", message, { temporary: true });

async function checkedAddress(host: string, net: Network, allowPrivate: boolean): Promise<Address> {
  const family = isIP(host);
  const all: Address[] = family
    ? [{ address: host, family: family === 6 ? 6 : 4 }]
    : await net.resolve(host).catch(() => []);
  const first = all.find((a) => a.family === 4) ?? all[0];
  if (!first) throw cannotConnect("The server's name couldn't be resolved");
  // One blocked answer refuses them all: a mixed reply is an attack or a mistake.
  if (!allowPrivate && !all.every((a) => isPublicAddress(a.address)))
    throw new DeliveryError("blocked", "The server's address isn't allowed");
  return first;
}

function exchange(
  req: GuardedRequest,
  host: string,
  to: { address: Address; port: number },
  ca: string | undefined,
  signal: AbortSignal,
): Promise<GuardedResponse> {
  const { url } = req;
  const body = typeof req.body === "string" ? Buffer.from(req.body) : req.body;
  return new Promise((resolve, reject) => {
    const fail = (err: unknown) =>
      reject(
        err instanceof DeliveryError
          ? err
          : isTlsFailure(err)
            ? new DeliveryError("tls", "A secure connection couldn't be made")
            : cannotConnect("The server couldn't be reached"),
      );
    const r = https.request(
      {
        host: isIP(host) ? to.address.address : host,
        port: to.port,
        path: `${url.pathname}${url.search}`,
        method: "POST",
        agent: false,
        ...(ca ? { ca } : {}),
        ...(isIP(host) ? {} : { servername: host }),
        // biome-ignore lint/suspicious/noExplicitAny: Node's lookup has two callback shapes
        lookup: (_host: string, o: any, cb: any) =>
          o?.all ? cb(null, [to.address]) : cb(null, to.address.address, to.address.family),
        headers: {
          ...req.headers,
          Host: url.host,
          "Content-Length": String(body.byteLength),
          "Accept-Encoding": "identity",
          Connection: "close",
          "User-Agent": "QuackUI",
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.byteLength;
          if (bytes > MAX_RESPONSE_BYTES) {
            fail(new DeliveryError("response_too_large", "The server's answer was too long"));
            r.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on("error", fail);
        res.on("aborted", () => fail(new Error("aborted")));
        res.on("end", () => {
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers))
            if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(", ") : v;
          resolve({ status: res.statusCode ?? 0, headers, body: Buffer.concat(chunks) });
        });
      },
    );
    r.on("error", fail);
    signal.addEventListener("abort", () => r.destroy(), { once: true });
    r.end(body);
  });
}

/** POSTs a request under the rules above. */
export async function guardedRequest(req: GuardedRequest, net: Network): Promise<GuardedResponse> {
  if (req.url.protocol !== "https:")
    throw new DeliveryError("blocked", "Only https addresses are allowed");
  const deadline = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new DeliveryError("timeout", "The server took too long to answer", { temporary: true }),
      );
      deadline.abort();
    }, req.timeoutMs);
  });
  const send = async () => {
    const host = req.url.hostname.replace(/^\[(.*)\]$/, "$1");
    const address = await checkedAddress(host, net, req.allowPrivate ?? false);
    if (deadline.signal.aborted) throw cannotConnect("The server couldn't be reached");
    const port = Number(req.url.port || 443);
    const to = net.dial?.(address, port) ?? { address, port };
    return exchange(req, host, to, net.ca, deadline.signal);
  };
  try {
    return await Promise.race([send(), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A response status as an outcome: 408, 429 and 5xx are temporary. */
export function statusError(res: GuardedResponse, retryAfterMs?: number): DeliveryError | null {
  const { status } = res;
  if (status >= 200 && status < 300) return null;
  if (status >= 300 && status < 400)
    return new DeliveryError("redirected", "The server answered with a redirect");
  if (status === 408 || status >= 500)
    return new DeliveryError("server_error", `The server answered ${status}`, {
      temporary: true,
      retryAfterMs,
    });
  if (status === 429)
    return new DeliveryError("rate_limited", "The server asked to slow down", {
      temporary: true,
      retryAfterMs,
    });
  return new DeliveryError("rejected", `The server answered ${status}`);
}
