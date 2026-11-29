import { BlockList, isIP } from "node:net";

/**
 * Forwarding headers the API trusts. Both the production server (server.ts) and the Vite dev proxy
 * drop whatever the client sent and set these from the connection they actually received. Only the
 * production server, and only for a connection from a configured trusted proxy, takes the client
 * address from X-Forwarded-For (`resolveClientAddress`).
 */
export const FORWARDING_HEADERS = [
  "x-forwarded-for",
  "x-forwarded-proto",
  "x-forwarded-host",
  "x-forwarded-port",
  "x-real-ip",
  "forwarded",
] as const;

export function forwardingHeaders(clientIp: string, proto: string, host: string) {
  return { "x-forwarded-for": clientIp, "x-forwarded-proto": proto, "x-forwarded-host": host };
}

/** One spelling per address: IPv4-mapped IPv6 as IPv4, other IPv6 compressed. Null if not an IP. */
export function canonicalIp(value: string): string | null {
  const version = isIP(value);
  if (version === 0) return null;
  if (version === 4) return value;
  const ip = value.replace(/%.*$/, ""); // zone id of a link-local address
  const v6 = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v6);
  if (!mapped) return v6;
  const [hi, lo] = [Number.parseInt(mapped[1] ?? "", 16), Number.parseInt(mapped[2] ?? "", 16)];
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join(".");
}

/** An X-Forwarded-For entry; some proxies write a port after the address. */
function forwardedIp(entry: string): string | null {
  const withPort = /^\[([^\]]+)\](?::\d+)?$/.exec(entry) ?? /^([\d.]+):\d+$/.exec(entry);
  return canonicalIp(withPort?.[1] ?? entry);
}

export type TrustedProxies = (ip: string) => boolean;

/**
 * Parse `QUACKUI_TRUSTED_PROXIES`: comma-separated IPs and CIDR ranges. Null when empty; throws
 * naming a bad entry, because ignoring one would silently put every user on one client IP.
 */
export function parseTrustedProxies(value: string | undefined): TrustedProxies | null {
  // One list per family: a BlockList also matches IPv4 addresses against IPv6 ranges that cover
  // their mapped form, which would let ::fffe:0:0/95 trust all of IPv4.
  const lists = { v4: new BlockList(), v6: new BlockList() };
  let empty = true;
  for (const entry of (value ?? "").split(",").map((e) => e.trim())) {
    if (!entry) continue;
    const bad = (why: string) => new Error(`QUACKUI_TRUSTED_PROXIES: "${entry}" ${why}`);
    const [, address = "", bits] = /^([^/%]+)(?:\/(\d{1,3}))?$/.exec(entry) ?? [];
    const ip = canonicalIp(address);
    if (!ip) throw bad("is not an IP address or CIDR range");
    const v4 = isIP(ip) === 4;
    const max = v4 ? 32 : 128;
    // A mapped range (::ffff:10.0.0.0/104) is the same range of IPv4 addresses.
    const offset = v4 && address.includes(":") ? 96 : 0;
    const prefix = bits === undefined ? max : Number(bits) - offset;
    if (prefix < 0 || prefix > max) throw bad("is not an IP address or CIDR range");
    if (prefix === 0) throw bad("covers every address");
    if (v4) lists.v4.addSubnet(ip, prefix, "ipv4");
    else lists.v6.addSubnet(ip, prefix, "ipv6");
    empty = false;
  }
  if (empty) return null;
  return (ip) => (isIP(ip) === 4 ? lists.v4.check(ip, "ipv4") : lists.v6.check(ip, "ipv6"));
}

/**
 * The client's address. X-Forwarded-For counts only when the connection came from a trusted proxy;
 * then it is read right to left (each proxy appends what it saw), skipping trusted proxies, and
 * stops at the first entry a trusted proxy did not vouch for.
 */
export function resolveClientAddress(
  peer: string,
  forwardedFor: string | null,
  trusted: TrustedProxies | null,
): string {
  if (!trusted) return peer;
  let client = canonicalIp(peer);
  if (!client) return peer;
  const chain = (forwardedFor ?? "").split(",").map((e) => e.trim());
  for (const entry of chain.reverse()) {
    if (!trusted(client)) break;
    const ip = forwardedIp(entry);
    if (!ip) break;
    client = ip;
  }
  return client;
}
