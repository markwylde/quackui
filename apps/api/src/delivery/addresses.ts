/**
 * Which addresses outbound requests may connect to (design D7): globally routable unicast only.
 * Everything in the IANA special-purpose registries is refused, whatever its notation.
 */
import { isIP } from "node:net";

function v4(text: string): number | null {
  if (isIP(text) !== 4) return null;
  return text.split(".").reduce((n, p) => n * 256 + Number(p), 0);
}

const V4_BLOCKED: [number, number][] = (
  [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.31.196.0", 24],
    ["192.52.193.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["192.175.48.0", 24],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4],
  ] as const
).map(([a, bits]) => [v4(a) as number, bits]);

const inV4 = (n: number, [base, bits]: [number, number]) =>
  Math.floor(n / 2 ** (32 - bits)) === Math.floor(base / 2 ** (32 - bits));

/** An IPv6 address as a 128-bit number; null when it isn't one or names a zone. */
function v6(text: string): bigint | null {
  if (isIP(text) !== 6 || text.includes("%")) return null;
  let s = text.toLowerCase();
  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted) {
    const n = v4(dotted[2] as string);
    if (n === null) return null;
    s = `${dotted[1]}${Math.floor(n / 65536).toString(16)}:${(n % 65536).toString(16)}`;
  }
  const [head = "", tail] = s.split("::");
  const a = head ? head.split(":") : [];
  const b = tail ? tail.split(":") : [];
  const groups =
    tail === undefined ? a : [...a, ...Array<string>(8 - a.length - b.length).fill("0"), ...b];
  if (groups.length !== 8) return null;
  return groups.reduce((n, g) => n * 65536n + BigInt(`0x${g}`), 0n);
}

const inV6 = (n: bigint, base: bigint, bits: number) =>
  n >> BigInt(128 - bits) === base >> BigInt(128 - bits);

const V6_GLOBAL = v6("2000::") as bigint;
const V6_BLOCKED: [bigint, number][] = (
  [
    ["2001::", 23],
    ["2001:db8::", 32],
    ["2002::", 16],
    ["2620:4f:8000::", 48],
    ["3fff::", 20],
  ] as const
).map(([a, bits]) => [v6(a) as bigint, bits]);

export function isPublicAddress(address: string): boolean {
  const four = v4(address);
  if (four !== null) return !V4_BLOCKED.some((r) => inV4(four, r));
  const six = v6(address);
  if (six === null) return false;
  // Only 2000::/3 is global unicast: that leaves out ::, ::1, mapped, compatible and NAT64
  // forms, fc00::/7, fe80::/10 and ff00::/8.
  return inV6(six, V6_GLOBAL, 3) && !V6_BLOCKED.some(([base, bits]) => inV6(six, base, bits));
}
