import { describe, expect, test } from "bun:test";
import { canonicalIp, parseTrustedProxies, resolveClientAddress } from "../forwarded.ts";

const trusted = parseTrustedProxies("10.0.0.0/8, 192.0.2.1 ,2001:db8:1::/48");
const client = (peer: string, xff: string | null) => resolveClientAddress(peer, xff, trusted);

describe("client address", () => {
  test("is the connecting address, as reported, when no proxy is configured", () => {
    for (const none of [parseTrustedProxies(undefined), parseTrustedProxies(" , ")]) {
      expect(none).toBeNull();
      expect(resolveClientAddress("10.0.0.1", "6.6.6.6", none)).toBe("10.0.0.1");
      expect(resolveClientAddress("::ffff:10.0.0.1", null, none)).toBe("::ffff:10.0.0.1");
    }
  });

  test("is the connecting address when that is not a trusted proxy", () => {
    expect(client("203.0.113.9", "6.6.6.6")).toBe("203.0.113.9");
    expect(client("11.0.0.0", "6.6.6.6")).toBe("11.0.0.0");
    expect(client("unknown", "6.6.6.6")).toBe("unknown");
  });

  test("is what a trusted proxy appended, not what the client sent", () => {
    expect(client("10.0.0.1", "203.0.113.7")).toBe("203.0.113.7");
    expect(client("10.255.255.255", "203.0.113.8")).toBe("203.0.113.8");
    expect(client("10.0.0.1", "6.6.6.6, 203.0.113.7")).toBe("203.0.113.7");
    expect(client("10.0.0.1", "10.0.0.9, 203.0.113.7")).toBe("203.0.113.7");
  });

  test("skips several trusted proxies", () => {
    expect(client("10.0.0.1", "6.6.6.6, 203.0.113.7, 192.0.2.1, 10.0.0.2")).toBe("203.0.113.7");
    expect(client("2001:db8:1::5", "2001:db8:2::7, 2001:db8:1::6")).toBe("2001:db8:2::7");
  });

  test("is the left-most address when all are trusted", () => {
    expect(client("10.0.0.1", "10.0.0.3, 10.0.0.2")).toBe("10.0.0.3");
  });

  test("stops at an entry that is not an address", () => {
    expect(client("10.0.0.1", "203.0.113.7, unknown")).toBe("10.0.0.1");
    expect(client("10.0.0.1", "203.0.113.7, nope, 10.0.0.2")).toBe("10.0.0.2");
    expect(client("10.0.0.1", "203.0.113.7, , 10.0.0.2")).toBe("10.0.0.2");
    expect(client("10.0.0.1", "203.0.113.7, 010.1.1.1")).toBe("10.0.0.1");
  });

  test("is the connecting address without a forwarding header", () => {
    expect(client("10.0.0.1", null)).toBe("10.0.0.1");
    expect(client("10.0.0.1", "")).toBe("10.0.0.1");
    expect(client("10.0.0.1", " , ")).toBe("10.0.0.1");
  });

  test("drops ports and writes each address one way", () => {
    expect(client("10.0.0.1", "203.0.113.7:5678")).toBe("203.0.113.7");
    expect(client("10.0.0.1", "[2001:db8::7]:5678")).toBe("2001:db8::7");
    expect(client("10.0.0.1", "[2001:db8::7]")).toBe("2001:db8::7");
    expect(client("10.0.0.1", "2001:DB8:0:0:0:0:0:7")).toBe("2001:db8::7");
    expect(client("10.0.0.1", "::ffff:203.0.113.7")).toBe("203.0.113.7");
  });

  test("trusts an IPv4 proxy reported as IPv4-mapped IPv6", () => {
    expect(client("::ffff:10.0.0.1", "203.0.113.7")).toBe("203.0.113.7");
    expect(canonicalIp("::ffff:a00:1")).toBe("10.0.0.1");
    expect(canonicalIp("fe80::1%eth0")).toBe("fe80::1");
    expect(canonicalIp("1.2.3.4%evil")).toBeNull();
  });
});

describe("QUACKUI_TRUSTED_PROXIES", () => {
  test("matches exactly the listed ranges", () => {
    const t = parseTrustedProxies("192.0.2.128/25,::ffff:198.51.100.0/120,2001:db8::1");
    expect(t?.("192.0.2.128")).toBe(true);
    expect(t?.("192.0.2.255")).toBe(true);
    expect(t?.("192.0.2.127")).toBe(false);
    expect(t?.("198.51.100.77")).toBe(true);
    expect(t?.("198.51.101.1")).toBe(false);
    expect(t?.("2001:db8::1")).toBe(true);
    expect(t?.("2001:db8::2")).toBe(false);
  });

  test("an IPv6 range never covers IPv4 addresses", () => {
    const t = parseTrustedProxies("::fffe:0:0/95,::/1");
    expect(t?.("203.0.113.7")).toBe(false);
    expect(t?.("::1")).toBe(true);
  });

  test("rejects bad entries by name", () => {
    for (const bad of [
      "10.0.0.0/40",
      "proxy.local",
      "10.0.0.0/",
      "10.0.0",
      "10.0.0.1/8/8",
      "2001:db8::/129",
      "::ffff:10.0.0.0/95",
      "fe80::1%eth0",
      "0.0.0.0/0",
      "::/0",
    ]) {
      expect(() => parseTrustedProxies(`127.0.0.1,${bad}`)).toThrow(`"${bad}"`);
    }
  });
});
