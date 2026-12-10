import { describe, expect, test } from "bun:test";
import { ConfigError, loadConfig } from "../src/config.ts";

test("defaults work with an empty environment", () => {
  const c = loadConfig({});
  expect(c).toMatchObject({
    port: 3000,
    adminEmail: "admin@quackui.local",
    adminPassword: "quackui-admin",
    samplesEnabled: true,
    sampleScale: "medium",
    dataDir: "/data",
    uploadsDir: "/uploads",
    publicUrl: undefined,
  });
  expect(c.adminPassword.length).toBeGreaterThanOrEqual(8);
});

test("empty strings fall back to defaults", () => {
  expect(loadConfig({ QUACKUI_PUBLIC_URL: "", QUACKUI_SAMPLE_SCALE: "" }).sampleScale).toBe(
    "medium",
  );
});

test("parses overrides", () => {
  const c = loadConfig({
    QUACKUI_SAMPLES: "false",
    QUACKUI_SAMPLE_SCALE: "small",
    QUACKUI_PUBLIC_URL: "https://bi.example.com/app",
  });
  expect(c.samplesEnabled).toBe(false);
  expect(c.sampleScale).toBe("small");
  expect(c.publicUrl).toBe("https://bi.example.com");
});

test("invalid values fail fast with a clear message", () => {
  expect(() => loadConfig({ QUACKUI_SAMPLE_SCALE: "huge" })).toThrow(ConfigError);
  expect(() => loadConfig({ QUACKUI_SAMPLE_SCALE: "huge" })).toThrow(/QUACKUI_SAMPLE_SCALE/);
  expect(() => loadConfig({ QUACKUI_ADMIN_PASSWORD: "short" })).toThrow(/QUACKUI_ADMIN_PASSWORD/);
});

test("query limits have defaults and are validated", () => {
  const q = loadConfig({}).query;
  expect(q).toMatchObject({
    timeoutMs: 60_000,
    maxRows: 100_000,
    concurrency: 4,
    queue: 32,
    memoryMb: 1024,
    threads: 2,
    cacheTtlMs: 3_600_000,
  });
  expect(loadConfig({ QUACKUI_QUERY_CACHE_TTL_MIN: "0" }).query.cacheTtlMs).toBe(0);
  expect(() => loadConfig({ QUACKUI_QUERY_CONCURRENCY: "0" })).toThrow(/QUACKUI_QUERY_CONCURRENCY/);
  expect(() => loadConfig({ QUACKUI_QUERY_MEMORY_MB: "10" })).toThrow(/QUACKUI_QUERY_MEMORY_MB/);
});

test("aggregate settings have defaults and are validated", () => {
  expect(loadConfig({}).query.aggregates).toEqual({
    dir: "/aggregates",
    maxRows: 5_000_000,
    timeoutMs: 600_000,
    // The longest of the query, batch, run and export timeouts, plus five minutes.
    graceMs: 3_600_000 + 300_000,
  });
  const c = loadConfig({
    QUACKUI_AGGREGATES_DIR: "/srv/agg",
    QUACKUI_AGGREGATE_MAX_ROWS: "1000",
    QUACKUI_AGGREGATE_TIMEOUT_S: "30",
    QUACKUI_RUN_TIMEOUT_S: "60",
  }).query.aggregates;
  expect(c).toEqual({ dir: "/srv/agg", maxRows: 1000, timeoutMs: 30_000, graceMs: 420_000 });
  expect(() => loadConfig({ QUACKUI_AGGREGATE_MAX_ROWS: "0" })).toThrow(
    /QUACKUI_AGGREGATE_MAX_ROWS/,
  );
  expect(() => loadConfig({ QUACKUI_AGGREGATE_TIMEOUT_S: "1" })).toThrow(
    /QUACKUI_AGGREGATE_TIMEOUT_S/,
  );
});

describe("single sign-on settings", () => {
  const sso = {
    QUACKUI_PUBLIC_URL: "https://bi.example.com",
    QUACKUI_OIDC_ISSUER: "https://idp.example.com/realms/main",
    QUACKUI_OIDC_CLIENT_ID: "quackui",
    QUACKUI_OIDC_CLIENT_SECRET: "super-secret-value",
  };

  test("off when no OIDC settings are present", () => {
    const c = loadConfig({});
    expect(c.oidc).toBeNull();
    expect(c.passwordLogin).toBe("all");
  });

  test("complete settings with defaults", () => {
    const c = loadConfig(sso);
    expect(c.oidc).toMatchObject({
      issuer: "https://idp.example.com/realms/main",
      clientId: "quackui",
      scopes: "openid email profile",
      label: "Sign in with SSO",
      allowedDomains: [],
      groupsClaim: "groups",
      groupMap: {},
      sessionMaxHours: 24,
      allowHttp: false,
      redirectUri: "https://bi.example.com/api/auth/oidc/callback",
    });
  });

  test("parses domains, the group map and the password policy", () => {
    const c = loadConfig({
      ...sso,
      QUACKUI_OIDC_ALLOWED_DOMAINS: "Example.com, corp.example.org",
      QUACKUI_OIDC_GROUP_MAP: '{"fin":"Finance","sales":["Sales","Everyone"]}',
      QUACKUI_OIDC_SESSION_MAX_HOURS: "8",
      QUACKUI_PASSWORD_LOGIN: "admins",
    });
    expect(c.oidc?.allowedDomains).toEqual(["example.com", "corp.example.org"]);
    expect(c.oidc?.groupMap).toEqual({ fin: ["Finance"], sales: ["Sales", "Everyone"] });
    expect(c.oidc?.sessionMaxHours).toBe(8);
    expect(c.passwordLogin).toBe("admins");
  });

  test("partial settings fail naming the missing setting", () => {
    const { QUACKUI_OIDC_CLIENT_SECRET: _s, ...noSecret } = sso;
    expect(() => loadConfig(noSecret)).toThrow(/QUACKUI_OIDC_CLIENT_SECRET/);
    const { QUACKUI_PUBLIC_URL: _p, ...noUrl } = sso;
    expect(() => loadConfig(noUrl)).toThrow(/QUACKUI_PUBLIC_URL/);
    expect(() => loadConfig({ QUACKUI_OIDC_GROUP_MAP: "{}" })).toThrow(/QUACKUI_OIDC_ISSUER/);
  });

  test("invalid settings fail without revealing the secret", () => {
    const bad = [
      { QUACKUI_OIDC_ISSUER: "http://idp.example.com" },
      { QUACKUI_OIDC_GROUP_MAP: "not json" },
      { QUACKUI_OIDC_GROUP_MAP: '{"a": 1}' },
      { QUACKUI_OIDC_SCOPES: "email profile" },
      { QUACKUI_OIDC_ALLOWED_DOMAINS: "@example.com" },
      { QUACKUI_OIDC_SESSION_MAX_HOURS: "0" },
      { QUACKUI_OIDC_ISSUER: "https://idp.example.com/.well-known/openid-configuration" },
      { QUACKUI_OIDC_ALLOWED_DOMAINS: " , ," },
    ];
    for (const b of bad) {
      let message = "";
      try {
        loadConfig({ ...sso, ...b });
      } catch (err) {
        expect(err).toBeInstanceOf(ConfigError);
        message = (err as Error).message;
      }
      expect(message).toContain(Object.keys(b)[0] as string);
      expect(message).not.toContain("super-secret-value");
    }
  });

  test("a plain-HTTP issuer needs the test-only switch", () => {
    const c = loadConfig({
      ...sso,
      QUACKUI_OIDC_ISSUER: "http://oidc:9000",
      QUACKUI_OIDC_ALLOW_HTTP: "true",
    });
    expect(c.oidc?.allowHttp).toBe(true);
  });

  test("limiting password sign-in needs SSO", () => {
    expect(() => loadConfig({ QUACKUI_PASSWORD_LOGIN: "admins" })).toThrow(
      /QUACKUI_PASSWORD_LOGIN/,
    );
  });
});

describe("export settings", () => {
  test("defaults", () => {
    expect(loadConfig({}).exports).toEqual({
      concurrency: 2,
      queue: 16,
      timeoutMs: 120_000,
      maxBytes: 50 * 1024 * 1024,
      pdfMaxRows: 2000,
      rendererUrl: "http://renderer:3100",
      rendererToken: null,
      rendererTokenFile: "/run/quackui-renderer/token",
    });
  });

  test("overrides", () => {
    const c = loadConfig({
      QUACKUI_EXPORT_CONCURRENCY: "4",
      QUACKUI_EXPORT_QUEUE: "0",
      QUACKUI_EXPORT_TIMEOUT_S: "30",
      QUACKUI_EXPORT_MAX_MB: "5",
      QUACKUI_EXPORT_PDF_MAX_ROWS: "100",
      QUACKUI_RENDERER_URL: "http://pdf:9000/",
      QUACKUI_RENDERER_TOKEN: "t".repeat(32),
    }).exports;
    expect(c).toMatchObject({
      concurrency: 4,
      queue: 0,
      timeoutMs: 30_000,
      maxBytes: 5 * 1024 * 1024,
      pdfMaxRows: 100,
      rendererUrl: "http://pdf:9000",
      rendererToken: "t".repeat(32),
    });
  });

  test("invalid values fail fast", () => {
    expect(() => loadConfig({ QUACKUI_EXPORT_CONCURRENCY: "0" })).toThrow(
      /QUACKUI_EXPORT_CONCURRENCY/,
    );
    expect(() => loadConfig({ QUACKUI_EXPORT_TIMEOUT_S: "1" })).toThrow(/QUACKUI_EXPORT_TIMEOUT_S/);
    expect(() => loadConfig({ QUACKUI_RENDERER_TOKEN: "short" })).toThrow(/QUACKUI_RENDERER_TOKEN/);
  });
});

test("report revisions kept: default 50, from 1 to 1000", () => {
  expect(loadConfig({}).reportRevisions).toBe(50);
  expect(loadConfig({ QUACKUI_REPORT_REVISIONS: "3" }).reportRevisions).toBe(3);
  expect(() => loadConfig({ QUACKUI_REPORT_REVISIONS: "0" })).toThrow(/QUACKUI_REPORT_REVISIONS/);
  expect(() => loadConfig({ QUACKUI_REPORT_REVISIONS: "1001" })).toThrow(
    /QUACKUI_REPORT_REVISIONS/,
  );
});

test("metrics: on by default, can be turned off, token optional and at least 16 characters", () => {
  expect(loadConfig({}).metrics).toEqual({ enabled: true, token: null });
  expect(loadConfig({ QUACKUI_METRICS_TOKEN: "" }).metrics.token).toBeNull();
  expect(loadConfig({ QUACKUI_METRICS: "false" }).metrics.enabled).toBe(false);
  const token = "m".repeat(16);
  expect(loadConfig({ QUACKUI_METRICS_TOKEN: token }).metrics.token).toBe(token);
  expect(() => loadConfig({ QUACKUI_METRICS_TOKEN: "short" })).toThrow(/QUACKUI_METRICS_TOKEN/);
  // Stray spaces around the value aren't part of the token.
  expect(loadConfig({ QUACKUI_METRICS_TOKEN: ` ${token} ` }).metrics.token).toBe(token);
  expect(() => loadConfig({ QUACKUI_METRICS_TOKEN: `${"x".repeat(10)}      ` })).toThrow(
    /QUACKUI_METRICS_TOKEN/,
  );
});

describe("ask your data provider (ask-your-data)", () => {
  const fails = (env: Record<string, string>, needle: string, readFile?: (p: string) => string) => {
    let message = "";
    try {
      loadConfig(env, readFile);
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      message = (e as Error).message;
    }
    expect(message).toContain(needle);
  };

  test("off without a provider", () => {
    expect(loadConfig({}).ai).toBeNull();
  });

  test("anthropic defaults its model and per-attempt timeout", () => {
    expect(
      loadConfig({ QUACKUI_AI_PROVIDER: "anthropic", QUACKUI_AI_API_KEY: "sk-test" }).ai,
    ).toEqual({
      provider: "anthropic",
      model: "claude-opus-5-5",
      apiKey: "sk-test",
      baseUrl: null,
      timeoutMs: 60_000,
    });
  });

  test("an unknown provider stops startup", () => {
    fails({ QUACKUI_AI_PROVIDER: "gemini" }, "QUACKUI_AI_PROVIDER: must be anthropic or openai");
  });

  test("openai needs a model", () => {
    fails(
      { QUACKUI_AI_PROVIDER: "openai", QUACKUI_AI_API_KEY: "k" },
      "QUACKUI_AI_MODEL: is required",
    );
  });

  test("anthropic needs a key", () => {
    fails({ QUACKUI_AI_PROVIDER: "anthropic" }, "QUACKUI_AI_API_KEY: an API key is required");
  });

  test("a keyless OpenAI-compatible server needs a base URL", () => {
    fails(
      { QUACKUI_AI_PROVIDER: "openai", QUACKUI_AI_MODEL: "llama" },
      "an API key or QUACKUI_AI_BASE_URL is required",
    );
    expect(
      loadConfig({
        QUACKUI_AI_PROVIDER: "openai",
        QUACKUI_AI_MODEL: "llama",
        QUACKUI_AI_BASE_URL: "http://ollama:11434/v1/",
      }).ai,
    ).toMatchObject({ apiKey: null, baseUrl: "http://ollama:11434/v1" });
    fails(
      { QUACKUI_AI_PROVIDER: "openai", QUACKUI_AI_MODEL: "x", QUACKUI_AI_BASE_URL: "ftp://x" },
      "QUACKUI_AI_BASE_URL",
    );
  });

  test("the key file is read and trimmed; missing, empty or doubled keys stop startup", () => {
    const env = { QUACKUI_AI_PROVIDER: "anthropic", QUACKUI_AI_API_KEY_FILE: "/run/key" };
    expect(loadConfig(env, () => "sk-file\n").ai?.apiKey).toBe("sk-file");
    fails(env, "QUACKUI_AI_API_KEY_FILE: can't read /run/key", () => {
      throw new Error("ENOENT");
    });
    fails(env, "QUACKUI_AI_API_KEY_FILE: /run/key is empty", () => "  \n");
    fails({ ...env, QUACKUI_AI_API_KEY: "k" }, "not both", () => "k");
  });

  test("the per-attempt timeout is whole seconds from 5 to 600", () => {
    const env = { QUACKUI_AI_PROVIDER: "anthropic", QUACKUI_AI_API_KEY: "k" };
    expect(loadConfig({ ...env, QUACKUI_AI_TIMEOUT_S: "600" }).ai?.timeoutMs).toBe(600_000);
    for (const bad of ["4", "601", "1.5", "soon"])
      fails({ ...env, QUACKUI_AI_TIMEOUT_S: bad }, "QUACKUI_AI_TIMEOUT_S");
  });

  test("settings without a provider are refused", () => {
    fails({ QUACKUI_AI_MODEL: "x" }, "QUACKUI_AI_MODEL: needs QUACKUI_AI_PROVIDER");
  });
});
