import { describe, expect, test } from "bun:test";
import { checkOrigin, HttpError, resolveClientIp, resolvePublicOrigin } from "../src/http.ts";

const req = (headers: Record<string, string>, method = "POST", url = "http://api:3000/api/x") =>
  new Request(url, { method, headers });

describe("public origin", () => {
  test("QUACKUI_PUBLIC_URL wins", () => {
    const r = req({ "x-forwarded-proto": "http", "x-forwarded-host": "localhost:8080" });
    expect(resolvePublicOrigin(r, { publicUrl: "https://bi.example.com" })).toBe(
      "https://bi.example.com",
    );
  });
  test("uses forwarded proto and host from the web proxy", () => {
    const r = req({ "x-forwarded-proto": "http", "x-forwarded-host": "localhost:8080" });
    expect(resolvePublicOrigin(r, { publicUrl: undefined })).toBe("http://localhost:8080");
  });
  test("falls back to the request URL without proxy headers", () => {
    expect(resolvePublicOrigin(req({}), { publicUrl: undefined })).toBe("http://api:3000");
  });
});

describe("origin check", () => {
  const expectForbidden = (fn: () => void) => {
    try {
      fn();
      throw new Error("expected rejection");
    } catch (e) {
      expect(e).toBeInstanceOf(HttpError);
      expect((e as HttpError).status).toBe(403);
    }
  };
  test("same origin passes", () => {
    expect(() =>
      checkOrigin(req({ origin: "https://bi.example.com" }), "https://bi.example.com"),
    ).not.toThrow();
  });
  test("foreign, scheme-mismatched, missing and null origins are rejected", () => {
    expectForbidden(() =>
      checkOrigin(req({ origin: "https://evil.example" }), "https://bi.example.com"),
    );
    expectForbidden(() =>
      checkOrigin(req({ origin: "http://bi.example.com" }), "https://bi.example.com"),
    );
    expectForbidden(() => checkOrigin(req({}), "https://bi.example.com"));
    expectForbidden(() => checkOrigin(req({ origin: "null" }), "https://bi.example.com"));
  });
  test("safe methods are not checked", () => {
    expect(() => checkOrigin(req({}, "GET"), "https://bi.example.com")).not.toThrow();
  });
});

test("client ip comes from the proxy's X-Forwarded-For", () => {
  expect(resolveClientIp(req({ "x-forwarded-for": "10.0.0.7" }), null)).toBe("10.0.0.7");
  expect(resolveClientIp(req({}), null)).toBe("unknown");
});
