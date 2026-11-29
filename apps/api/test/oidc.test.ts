import { describe, expect, test } from "bun:test";
import {
  assertSecureMetadata,
  isUnreachable,
  needsUserInfo,
  resolveClaims,
} from "../src/auth/oidc.ts";
import { domainAllowed } from "../src/auth/sso.ts";
import { safeReturnPath } from "../src/auth/sso-routes.ts";

const meta = (over: Record<string, unknown> = {}) => ({
  authorization_endpoint: "https://idp.test/authorize",
  token_endpoint: "https://idp.test/token",
  userinfo_endpoint: "https://idp.test/userinfo",
  jwks_uri: "https://idp.test/jwks",
  ...over,
});

describe("provider metadata", () => {
  test("every endpoint must be https", () => {
    expect(() => assertSecureMetadata(meta(), "https://idp.test", false)).not.toThrow();
    for (const key of [
      "authorization_endpoint",
      "token_endpoint",
      "userinfo_endpoint",
      "jwks_uri",
    ]) {
      expect(() =>
        assertSecureMetadata(meta({ [key]: "http://idp.test/x" }), "https://idp.test", true),
      ).toThrow(key);
    }
  });

  test("plain HTTP only for an HTTP issuer allowed by test configuration", () => {
    const http = meta({
      token_endpoint: "http://oidc:9000/token",
      jwks_uri: "http://oidc:9000/jwks",
    });
    expect(() => assertSecureMetadata(http, "http://oidc:9000", true)).not.toThrow();
    expect(() => assertSecureMetadata(http, "http://oidc:9000", false)).toThrow();
  });

  test("query response mode is required when modes are listed", () => {
    expect(() =>
      assertSecureMetadata(
        meta({ response_modes_supported: ["form_post"] }),
        "https://idp.test",
        false,
      ),
    ).toThrow(/query/);
  });
});

describe("claims", () => {
  test("ID token pair wins when complete", () => {
    const c = resolveClaims(
      { sub: "s", email: "A@x.io", email_verified: true, name: "A", groups: ["g"] },
      { email: "b@x.io", email_verified: true },
      "groups",
    );
    expect(c).toEqual({
      subject: "s",
      email: "a@x.io",
      emailVerified: true,
      name: "A",
      groups: ["g"],
      attributes: new Map(),
    });
  });

  test("attribute claims: the ID token's wins whatever it holds, only own names count", () => {
    const of = (id: object, info: object | null, ...names: string[]) =>
      resolveClaims({ sub: "s", ...id }, info as never, "groups", names).attributes;
    expect(of({ region: "UK" }, { region: "FR" }, "region").get("region")).toBe("UK");
    expect(of({}, { region: "FR" }, "region").get("region")).toBe("FR");
    for (const v of [null, "", {}, []])
      expect(of({ region: v }, { region: "FR" }, "region").get("region")).toEqual(v as never);
    expect(of({}, {}, "region").has("region")).toBe(false);
    expect(of({}, {}, "constructor", "__proto__", "toString").size).toBe(0);
    const url = "https://example.com/region";
    expect(of({ [url]: "UK" }, null, url).get(url)).toBe("UK");
    expect(of({ other: 1 }, null, "region").size).toBe(0);
  });

  test("an email attribute needs a verified address from one source", () => {
    const of = (id: object, info: object | null = null) =>
      resolveClaims({ sub: "s", ...id }, info as never, "groups", ["email"]).attributes.get(
        "email",
      );
    expect(of({ email: "a@x.io", email_verified: true })).toBe("a@x.io");
    expect(of({ email: "a@x.io", email_verified: false })).toBeUndefined();
    expect(of({ email: "a@x.io" }, { email_verified: true })).toBeUndefined();
    // The ID token's claim wins even when it has no address, and the text is used as sent.
    expect(of({ email: null }, { email: "a@x.io", email_verified: true })).toBeUndefined();
    expect(of({ email: "Ann.B@x.io", email_verified: true })).toBe("Ann.B@x.io");
    expect(of({}, { email: "Ann.B@x.io", email_verified: true })).toBe("Ann.B@x.io");
  });

  test("an incomplete ID token pair is replaced whole by UserInfo, never mixed", () => {
    expect(
      resolveClaims({ sub: "s", email: "a@x.io" }, { email_verified: true }, "groups"),
    ).toMatchObject({
      email: null,
      emailVerified: false,
    });
    expect(
      resolveClaims({ sub: "s", email_verified: true }, { email: "b@x.io" }, "groups"),
    ).toMatchObject({ email: "b@x.io", emailVerified: false });
    expect(
      resolveClaims({ sub: "s" }, { email: "b@x.io", email_verified: "true" }, "groups"),
    ).toMatchObject({ email: "b@x.io", emailVerified: true });
  });

  test("an invalid email counts as none", () => {
    expect(
      resolveClaims({ sub: "s", email: "jdoe", email_verified: true }, null, "g"),
    ).toMatchObject({
      email: null,
      emailVerified: false,
    });
  });

  test("name and groups fall back individually; unusable groups are null", () => {
    const c = resolveClaims({ sub: "s", roles: "one" }, { name: "U", roles: ["x"] }, "roles");
    expect(c.name).toBe("U");
    expect(c.groups).toEqual(["one"]);
    expect(resolveClaims({ sub: "s", groups: [1] }, null, "groups").groups).toBeNull();
    expect(resolveClaims({ sub: "s" }, null, "groups").groups).toBeNull();
  });

  test("UserInfo is needed only for what the ID token lacks", () => {
    expect(
      needsUserInfo({ email: "a", email_verified: true, name: "n", groups: [] }, "groups"),
    ).toBe(false);
    expect(needsUserInfo({ email: "a", email_verified: true, name: "n" }, "groups")).toBe(true);
    expect(needsUserInfo({ email: "a", name: "n", groups: [] }, "groups")).toBe(true);
  });
});

test("allowed domains match exactly, ignoring case, and need a verified email", () => {
  expect(domainAllowed("a@Example.com", true, ["example.com"])).toBe(true);
  expect(domainAllowed("a@sub.example.com", true, ["example.com"])).toBe(false);
  expect(domainAllowed("a@example.com", false, ["example.com"])).toBe(false);
  expect(domainAllowed(null, false, [])).toBe(true);
});

test("return paths stay on QuackUI", () => {
  expect(safeReturnPath("/reports/1?x=2#h")).toBe("/reports/1?x=2#h");
  for (const bad of [
    null,
    "",
    "https://evil.test",
    "//evil.test",
    "/\\evil.test",
    "/a\\b",
    "/login",
    "/api/x",
    "/\tx",
  ]) {
    expect(safeReturnPath(bad)).toBe("/home");
  }
});

test("timeouts wrapped by openid-client count as unreachable", () => {
  expect(isUnreachable(Object.assign(new Error("x"), { code: "OAUTH_TIMEOUT" }))).toBe(true);
  expect(isUnreachable(Object.assign(new Error("x"), { code: "OAUTH_ABORT" }))).toBe(true);
  expect(isUnreachable(new Error("bad token"))).toBe(false);
});
