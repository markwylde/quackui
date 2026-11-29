import { EmailSchema } from "@quackui/shared";
import * as client from "openid-client";
import type { OidcConfig } from "../config.ts";
import { log } from "../log.ts";

/** Raised when the provider can't be used: unreachable, or its discovery document is unsafe. */
export class OidcUnavailable extends Error {}

export type OidcFetch = client.CustomFetch;

/** The claims QuackUI uses, resolved from the ID token and, for what it lacks, UserInfo. */
export type ResolvedClaims = {
  subject: string;
  /** Email and its verified mark always come from one source together. */
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  /** Group claim values, or null when the claim is missing or not a string or string list. */
  groups: string[] | null;
  /** Raw values of the claims user attributes read; a claim that wasn't sent isn't a key. */
  attributes: Map<string, unknown>;
};

type Claims = Record<string, unknown>;

const ENDPOINTS = ["authorization_endpoint", "token_endpoint", "userinfo_endpoint", "jwks_uri"];

/**
 * Every endpoint the server will send to or redirect to must be HTTPS. A plain-HTTP issuer is
 * accepted only when `allowHttp` (test configuration); even then an HTTPS issuer may not
 * advertise plain-HTTP endpoints.
 */
export function assertSecureMetadata(
  metadata: Record<string, unknown>,
  issuer: string,
  allowHttp: boolean,
) {
  const httpOk = allowHttp && new URL(issuer).protocol === "http:";
  for (const key of ENDPOINTS) {
    const value = metadata[key];
    if (value === undefined) {
      if (key === "userinfo_endpoint") continue;
      throw new OidcUnavailable(`provider metadata has no ${key}`);
    }
    if (typeof value !== "string") throw new OidcUnavailable(`provider ${key} is not a URL`);
    const protocol = new URL(value).protocol;
    if (protocol !== "https:" && !(httpOk && protocol === "http:")) {
      throw new OidcUnavailable(`provider ${key} does not use https`);
    }
  }
  const modes = metadata.response_modes_supported;
  if (Array.isArray(modes) && !modes.includes("query")) {
    throw new OidcUnavailable("provider does not support the query response mode");
  }
}

const isVerified = (v: unknown) => v === true || v === "true";

function groupValues(v: unknown): string[] | null {
  if (typeof v === "string") return [v];
  if (Array.isArray(v) && v.every((x) => typeof x === "string")) return v as string[];
  return null;
}

/** Does the ID token lack anything UserInfo could supply? */
export function needsUserInfo(
  id: Claims,
  groupsClaim: string,
  wantGroups = true,
  attributeClaims: string[] = [],
): boolean {
  const hasEmailPair = typeof id.email === "string" && id.email_verified !== undefined;
  return (
    !hasEmailPair ||
    typeof id.name !== "string" ||
    (wantGroups && id[groupsClaim] === undefined) ||
    attributeClaims.some((c) => !Object.hasOwn(id, c))
  );
}

/**
 * Merge ID token and UserInfo claims (D2). `email` and `email_verified` are one pair: taken from
 * the ID token only when it has both, otherwise both from UserInfo. Name and groups fall back
 * individually.
 */
export function resolveClaims(
  id: Claims,
  userInfo: Claims | null,
  groupsClaim: string,
  attributeClaims: string[] = [],
): ResolvedClaims {
  const subject = typeof id.sub === "string" ? id.sub : "";
  const fromId = typeof id.email === "string" && id.email_verified !== undefined;
  const source = fromId ? id : userInfo;
  // An address that isn't a valid email counts as none (never matched, linked or stored).
  const parsed =
    source && typeof source.email === "string" ? EmailSchema.safeParse(source.email) : null;
  const email = parsed?.success ? parsed.data : null;
  const emailVerified = email !== null && isVerified(source?.email_verified);
  const nameOf = (c: Claims | null) =>
    c && typeof c.name === "string" && c.name.trim() ? c.name.trim() : null;
  const name = nameOf(id) ?? nameOf(userInfo);
  const groups =
    id[groupsClaim] !== undefined
      ? groupValues(id[groupsClaim])
      : groupValues(userInfo?.[groupsClaim]);
  const attributes = new Map<string, unknown>();
  for (const claim of attributeClaims) {
    // An address decides rows only when the provider verified it.
    if (claim === "email") {
      const missing = !Object.hasOwn(id, claim) || typeof id.email === "string";
      if (missing && emailVerified) attributes.set(claim, source?.email);
      continue;
    }
    // The ID token's claim wins whatever it holds. Own properties only: names are free text.
    const from = [id, userInfo].find((c) => c && Object.hasOwn(c, claim));
    if (from) attributes.set(claim, from[claim]);
  }
  return { subject, email, emailVerified, name, groups, attributes };
}

export type StartedFlow = { url: URL; state: string; nonce: string; codeVerifier: string };

/** One configured provider: lazy, cached discovery (retried after failure) and the code flow. */
export class OidcService {
  private discovered: Promise<client.Configuration> | undefined;

  constructor(
    readonly settings: OidcConfig,
    /** Tests route provider requests to an in-process fake. */
    private readonly fetchImpl?: OidcFetch,
  ) {}

  configuration(): Promise<client.Configuration> {
    this.discovered ??= this.discover().catch((err) => {
      this.discovered = undefined;
      throw err;
    });
    return this.discovered;
  }

  private async discover(): Promise<client.Configuration> {
    const s = this.settings;
    const options: client.DiscoveryRequestOptions = { timeout: 10 };
    if (s.allowHttp) options.execute = [client.allowInsecureRequests];
    if (this.fetchImpl) options[client.customFetch] = this.fetchImpl;
    let config: client.Configuration;
    try {
      config = await client.discovery(
        new URL(s.issuer),
        s.clientId,
        { client_secret: s.clientSecret, response_types: ["code"] },
        client.ClientSecretPost(s.clientSecret),
        options,
      );
    } catch (err) {
      log.warn("oidc discovery failed", { issuer: s.issuer, err: describe(err) });
      throw new OidcUnavailable("provider discovery failed");
    }
    try {
      assertSecureMetadata(
        config.serverMetadata() as unknown as Record<string, unknown>,
        s.issuer,
        s.allowHttp,
      );
    } catch (err) {
      log.error("oidc provider refused as misconfigured", { issuer: s.issuer, err: describe(err) });
      throw err;
    }
    // Authenticate at the token endpoint the way the provider supports: client_secret_post,
    // or client_secret_basic when that is all it lists.
    const methods = config.serverMetadata().token_endpoint_auth_methods_supported;
    if (
      Array.isArray(methods) &&
      !methods.includes("client_secret_post") &&
      methods.includes("client_secret_basic")
    ) {
      config = new client.Configuration(
        config.serverMetadata(),
        s.clientId,
        { client_secret: s.clientSecret, response_types: ["code"] },
        client.ClientSecretBasic(s.clientSecret),
      );
      if (this.fetchImpl) config[client.customFetch] = this.fetchImpl;
      if (s.allowHttp) client.allowInsecureRequests(config);
    }
    // Validate ID token signatures against the provider's key set too (openid-client otherwise
    // trusts a token-endpoint response on TLS alone); keys are fetched and rotated as needed.
    client.enableNonRepudiationChecks(config);
    return config;
  }

  /** Discover again, so a provider that went down since is reported as unavailable. */
  private refresh(): Promise<client.Configuration> {
    const next = this.discover();
    // Keep the cached configuration (and its key set) only until a fresh one succeeds.
    next.then(
      (c) => {
        this.discovered = Promise.resolve(c);
      },
      () => {
        this.discovered = undefined;
      },
    );
    return next;
  }

  async start(): Promise<StartedFlow> {
    const config = await this.refresh();
    const codeVerifier = client.randomPKCECodeVerifier();
    const state = client.randomState();
    const nonce = client.randomNonce();
    const url = client.buildAuthorizationUrl(config, {
      redirect_uri: this.settings.redirectUri,
      response_type: "code",
      scope: this.settings.scopes,
      state,
      nonce,
      code_challenge: await client.calculatePKCECodeChallenge(codeVerifier),
      code_challenge_method: "S256",
    });
    return { url, state, nonce, codeVerifier };
  }

  /**
   * Exchange the code and validate the response and ID token (signature, issuer, audience,
   * expiry, nonce), then resolve the claims QuackUI uses.
   */
  async complete(
    callbackQuery: string,
    checks: { state: string; nonce: string; codeVerifier: string },
    attributeClaims: string[] = [],
  ): Promise<ResolvedClaims> {
    const config = await this.configuration();
    const current = new URL(this.settings.redirectUri);
    current.search = callbackQuery;
    const tokens = await client.authorizationCodeGrant(
      config,
      current,
      {
        pkceCodeVerifier: checks.codeVerifier,
        expectedState: checks.state,
        expectedNonce: checks.nonce,
        idTokenExpected: true,
      },
      { redirect_uri: this.settings.redirectUri },
    );
    const id = tokens.claims() as Claims | undefined;
    if (!id || typeof id.sub !== "string" || !id.sub) throw new Error("ID token has no subject");
    let userInfo: Claims | null = null;
    const hasUserInfo = Boolean(config.serverMetadata().userinfo_endpoint);
    const wantGroups = Object.keys(this.settings.groupMap).length > 0;
    if (hasUserInfo && needsUserInfo(id, this.settings.groupsClaim, wantGroups, attributeClaims)) {
      let fetched: Claims | null = null;
      try {
        fetched = (await client.fetchUserInfo(
          config,
          tokens.access_token,
          client.skipSubjectCheck,
        )) as Claims;
      } catch (err) {
        // UserInfo only fills gaps; when it can't be read those claims count as missing.
        log.warn("oidc userinfo unavailable; using ID token claims only", { err: describe(err) });
      }
      if (fetched && fetched.sub !== id.sub) throw new Error("UserInfo subject mismatch");
      userInfo = fetched;
    }
    return resolveClaims(id, userInfo, this.settings.groupsClaim, attributeClaims);
  }
}

/** Error text for logs: never tokens, codes or secrets (library messages don't include them). */
export function describe(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    return `${err.name}${typeof code === "string" ? ` ${code}` : ""}: ${err.message}`;
  }
  return String(err);
}

/** Did the provider fail to answer, as opposed to answering with something invalid? */
export function isUnreachable(err: unknown): boolean {
  if (err instanceof OidcUnavailable) return true;
  const e = err as { name?: string; code?: string; cause?: unknown };
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return true;
  // openid-client wraps timeouts and aborts in a ClientError with these codes.
  if (e?.code === "OAUTH_TIMEOUT" || e?.code === "OAUTH_ABORT") return true;
  if (e?.code === "OAUTH_RESPONSE_IS_NOT_CONFORM" || e?.code === "OAUTH_INVALID_RESPONSE") {
    return false;
  }
  return err instanceof TypeError;
}
