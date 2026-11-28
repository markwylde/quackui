import { describe, expect, test } from "bun:test";
import { hashPassword, verifyPassword } from "../src/auth/password.ts";
import {
  clearSessionCookie,
  hashToken,
  newToken,
  readSessionToken,
  sessionCookie,
} from "../src/auth/session.ts";

describe("passwords", () => {
  test("argon2id hash verifies and is not plaintext", async () => {
    const h = await hashPassword("correct horse");
    expect(h.startsWith("$argon2id$")).toBe(true);
    expect(h).not.toContain("correct horse");
    expect(await verifyPassword("correct horse", h)).toBe(true);
    expect(await verifyPassword("wrong horse", h)).toBe(false);
  });
  test("rejects passwords shorter than 8", async () => {
    await expect(hashPassword("1234567")).rejects.toThrow(/at least 8/);
  });
});

describe("session tokens and cookies", () => {
  test("tokens are random and hashed deterministically", () => {
    const a = newToken();
    expect(a).not.toBe(newToken());
    expect(a.length).toBeGreaterThanOrEqual(43);
    expect(hashToken(a)).toBe(hashToken(a));
    expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
  });
  test("cookie flags", () => {
    const c = sessionCookie("tok", false);
    expect(c).toContain("quackui_session=tok");
    expect(c).toContain("HttpOnly");
    expect(c).toContain("SameSite=Lax");
    expect(c).not.toContain("Secure");
    expect(sessionCookie("tok", true)).toContain("Secure");
    expect(clearSessionCookie(true)).toContain("Max-Age=0");
  });
  test("reads the session cookie among others", () => {
    const r = new Request("http://x", { headers: { cookie: "a=1; quackui_session=abc=; b=2" } });
    expect(readSessionToken(r)).toBe("abc=");
  });
});
