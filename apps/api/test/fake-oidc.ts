/**
 * An in-process OpenID Connect provider for tests. QuackUI's OidcService reaches it through a
 * custom fetch, so the issuer can be an https URL without TLS. It signs real RS256 ID tokens and
 * checks the client secret, redirect URI and PKCE verifier, so openid-client does the real
 * discovery, token exchange and signature validation under Bun.
 */

export type FakeIdentity = {
  sub: string;
  /** Claims for the ID token (beyond iss/aud/sub/nonce/iat/exp). */
  id?: Record<string, unknown>;
  /** Claims UserInfo returns (sub defaults to the identity's). */
  userInfo?: Record<string, unknown>;
};

type Pending = {
  identity: FakeIdentity;
  clientId: string;
  redirectUri: string;
  nonce: string;
  challenge: string;
};

const b64url = (data: ArrayBuffer | Uint8Array | string) =>
  Buffer.from(typeof data === "string" ? data : new Uint8Array(data as ArrayBuffer)).toString(
    "base64url",
  );

async function rsaKey() {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>;
  return { pair, jwk };
}

export async function signJwt(
  key: CryptoKey,
  kid: string,
  payload: Record<string, unknown>,
): Promise<string> {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
  const body = b64url(JSON.stringify(payload));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, Buffer.from(`${header}.${body}`));
  return `${header}.${body}.${b64url(sig)}`;
}

export type FakeProvider = Awaited<ReturnType<typeof fakeProvider>>;

export async function fakeProvider(
  opts: {
    issuer?: string;
    clientId?: string;
    clientSecret?: string;
    /** Where browsers reach the authorization endpoint, when not at the issuer's host. */
    browserUrl?: string;
  } = {},
) {
  const issuer = opts.issuer ?? "https://idp.test";
  const clientId = opts.clientId ?? "quackui";
  const clientSecret = opts.clientSecret ?? "s3cret-value";
  const signing = await rsaKey();
  const rogue = await rsaKey();
  const kid = "k1";
  const pending = new Map<string, Pending>();
  const accessTokens = new Map<string, FakeIdentity>();
  const state = {
    /** Every request fails as if the provider were unreachable. */
    down: false,
    /** Overrides merged into the discovery document. */
    metadata: {} as Record<string, unknown>,
    /** Tamper with the next ID tokens. */
    tamper: null as null | "signature" | "audience" | "expired" | "nonce" | "issuer",
    /** Accept only HTTP Basic client authentication at the token endpoint. */
    basicOnly: false,
    /** UserInfo answers 403. */
    userInfoForbidden: false,
    /** Runs once the next token response is decided, before it is sent. */
    onToken: null as null | (() => Promise<unknown>),
    requests: [] as string[],
  };

  const discovery = () => ({
    issuer,
    authorization_endpoint: `${opts.browserUrl ?? issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    userinfo_endpoint: `${issuer}/userinfo`,
    jwks_uri: `${issuer}/jwks`,
    response_types_supported: ["code"],
    subject_types_supported: ["public"],
    id_token_signing_alg_values_supported: ["RS256"],
    token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
    code_challenge_methods_supported: ["S256"],
    ...state.metadata,
  });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    state.requests.push(`${req.method} ${url.pathname}`);
    if (state.down) throw new TypeError("fetch failed: connection refused");
    if (url.pathname === "/.well-known/openid-configuration") return json(discovery());
    if (url.pathname === "/jwks") {
      return json({ keys: [{ ...signing.jwk, kid, alg: "RS256", use: "sig" }] });
    }
    if (url.pathname === "/token" && req.method === "POST") {
      const form = new URLSearchParams(await req.text());
      let id = form.get("client_id");
      let secret = form.get("client_secret");
      const auth = req.headers.get("authorization");
      if (state.basicOnly && !auth?.startsWith("Basic ")) {
        return json({ error: "invalid_client" }, 401);
      }
      if (auth?.startsWith("Basic ")) {
        const [u, p] = Buffer.from(auth.slice(6), "base64").toString().split(":");
        id = decodeURIComponent(u ?? "");
        secret = decodeURIComponent(p ?? "");
      }
      if (id !== clientId || secret !== clientSecret) {
        return json({ error: "invalid_client" }, 401);
      }
      const code = form.get("code") ?? "";
      const p = pending.get(code);
      pending.delete(code);
      if (!p || form.get("redirect_uri") !== p.redirectUri) {
        return json({ error: "invalid_grant" }, 400);
      }
      const verifier = form.get("code_verifier") ?? "";
      const digest = await crypto.subtle.digest("SHA-256", Buffer.from(verifier));
      if (b64url(digest) !== p.challenge) return json({ error: "invalid_grant" }, 400);
      const now = Math.floor(Date.now() / 1000);
      const t = state.tamper;
      const payload = {
        iss: t === "issuer" ? "https://evil.test" : issuer,
        aud: t === "audience" ? "someone-else" : clientId,
        sub: p.identity.sub,
        nonce: t === "nonce" ? "wrong-nonce" : p.nonce,
        iat: t === "expired" ? now - 7200 : now,
        exp: t === "expired" ? now - 3600 : now + 300,
        ...p.identity.id,
      };
      const key = t === "signature" ? rogue.pair.privateKey : signing.pair.privateKey;
      const accessToken = crypto.randomUUID();
      accessTokens.set(accessToken, p.identity);
      const hook = state.onToken;
      state.onToken = null;
      await hook?.();
      return json({
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: 300,
        id_token: await signJwt(key, kid, payload),
      });
    }
    if (url.pathname === "/userinfo" && state.userInfoForbidden) {
      return json({ error: "insufficient_scope" }, 403);
    }
    if (url.pathname === "/userinfo") {
      const token = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
      const identity = accessTokens.get(token);
      if (!identity) return json({ error: "invalid_token" }, 401);
      return json({ sub: identity.sub, ...identity.userInfo });
    }
    return json({ error: "not_found" }, 404);
  }

  return {
    issuer,
    clientId,
    clientSecret,
    state,
    env: {
      QUACKUI_OIDC_ISSUER: issuer,
      QUACKUI_OIDC_CLIENT_ID: clientId,
      QUACKUI_OIDC_CLIENT_SECRET: clientSecret,
    } as Record<string, string>,
    /** For OidcService: route provider requests here. */
    fetch: (async (url: string, options: RequestInit) =>
      handle(new Request(url, options))) as unknown as (
      url: string,
      options: unknown,
    ) => Promise<Response>,
    /** A real HTTP server for the provider (e2e and manual checks). */
    handle,
    /**
     * Play the provider's authorization step: check the request and return the callback URL
     * (path and query) the browser would be sent to.
     */
    authorize(authorizationUrl: string, identity: FakeIdentity): string {
      const u = new URL(authorizationUrl);
      if (`${u.origin}${u.pathname}` !== `${opts.browserUrl ?? issuer}/authorize`) {
        throw new Error(`unexpected authorization endpoint ${u.href}`);
      }
      const back = new URL(this.issueCode(u.searchParams, identity));
      return `${back.pathname}${back.search}`;
    },

    /** Check an authorization request and return the full redirect back to the client. */
    issueCode(q: URLSearchParams, identity: FakeIdentity): string {
      if (q.get("client_id") !== clientId) throw new Error("wrong client_id");
      if (q.get("response_type") !== "code") throw new Error("not the code flow");
      if (q.get("code_challenge_method") !== "S256") throw new Error("no PKCE");
      if (!q.get("scope")?.split(" ").includes("openid")) throw new Error("no openid scope");
      const code = crypto.randomUUID();
      pending.set(code, {
        identity,
        clientId,
        redirectUri: q.get("redirect_uri") ?? "",
        nonce: q.get("nonce") ?? "",
        challenge: q.get("code_challenge") ?? "",
      });
      const back = new URL(q.get("redirect_uri") ?? "");
      back.searchParams.set("code", code);
      back.searchParams.set("state", q.get("state") ?? "");
      back.searchParams.set("iss", issuer);
      return back.href;
    },
  };
}
