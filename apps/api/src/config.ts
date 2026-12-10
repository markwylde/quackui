import { extensionDir } from "@quackui/catalog";
import { DEFAULT_QUERY_BATCH_TIMEOUT_S } from "@quackui/shared";
import { z } from "zod";

const bool = z
  .enum(["true", "false", "1", "0", "yes", "no"])
  .transform((v) => v === "true" || v === "1" || v === "yes");

export const DEFAULT_ADMIN_PASSWORD = "quackui-admin";

const ConfigSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().min(1).default("postgres://quackui:quackui@postgres:5432/quackui"),
  QUACKUI_PUBLIC_URL: z
    .url()
    .transform((u) => new URL(u).origin)
    .optional(),
  QUACKUI_ADMIN_EMAIL: z.email().default("admin@quackui.local"),
  QUACKUI_ADMIN_PASSWORD: z.string().min(8).default(DEFAULT_ADMIN_PASSWORD),
  QUACKUI_DATA_DIR: z.string().default("/data"),
  QUACKUI_UPLOADS_DIR: z.string().default("/uploads"),
  QUACKUI_AGGREGATES_DIR: z.string().default("/aggregates"),
  QUACKUI_AGGREGATE_MAX_ROWS: z.coerce.number().int().min(1).max(1_000_000_000).default(5_000_000),
  QUACKUI_AGGREGATE_TIMEOUT_S: z.coerce.number().int().min(5).max(86_400).default(600),
  QUACKUI_SAMPLES: bool.default(true),
  QUACKUI_SAMPLE_SCALE: z.enum(["small", "medium", "large"]).default("medium"),
  QUACKUI_MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(1_048_576).default(2048),
  QUACKUI_LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  QUACKUI_QUERY_TIMEOUT_S: z.coerce.number().int().min(1).max(3600).default(60),
  QUACKUI_QUERY_BATCH_TIMEOUT_S: z.coerce
    .number()
    .int()
    .min(1)
    .max(3600)
    .default(DEFAULT_QUERY_BATCH_TIMEOUT_S),
  QUACKUI_QUERY_BATCH_MAX_RESULT_MB: z.coerce.number().int().min(1).max(1024).default(128),
  QUACKUI_QUERY_MAX_ROWS: z.coerce.number().int().min(1).max(10_000_000).default(100_000),
  QUACKUI_QUERY_MAX_RESULT_MB: z.coerce.number().int().min(1).max(4096).default(50),
  QUACKUI_QUERY_CONCURRENCY: z.coerce.number().int().min(1).max(256).default(4),
  QUACKUI_QUERY_QUEUE: z.coerce.number().int().min(0).max(10_000).default(32),
  QUACKUI_QUERY_MEMORY_MB: z.coerce.number().int().min(64).max(1_048_576).default(1024),
  QUACKUI_QUERY_THREADS: z.coerce.number().int().min(1).max(256).default(2),
  QUACKUI_QUERY_CACHE_TTL_MIN: z.coerce.number().int().min(0).max(525_600).default(60),
  QUACKUI_QUERY_CACHE_MAX_KB: z.coerce.number().int().min(1).max(1_048_576).default(5120),
  QUACKUI_QUERY_CACHE_TOTAL_MB: z.coerce.number().int().min(1).max(1_048_576).default(512),
  QUACKUI_REPORT_REVISIONS: z.coerce.number().int().min(1).max(1000).default(50),
  QUACKUI_RUN_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(2),
  QUACKUI_RUN_RETENTION: z.coerce.number().int().min(1).max(100_000).default(100),
  QUACKUI_RUN_TIMEOUT_S: z.coerce.number().int().min(10).max(86_400).default(3600),
  QUACKUI_RUN_MAX_MB: z.coerce.number().int().min(1).max(4096).default(25),
  QUACKUI_EXPORT_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(2),
  QUACKUI_EXPORT_QUEUE: z.coerce.number().int().min(0).max(1000).default(16),
  QUACKUI_EXPORT_TIMEOUT_S: z.coerce.number().int().min(5).max(3600).default(120),
  QUACKUI_EXPORT_MAX_MB: z.coerce.number().int().min(1).max(1024).default(50),
  QUACKUI_EXPORT_PDF_MAX_ROWS: z.coerce.number().int().min(1).max(100_000).default(2000),
  QUACKUI_RENDERER_URL: z.url().default("http://renderer:3100"),
  QUACKUI_RENDERER_TOKEN: z.string().min(16).optional(),
  QUACKUI_RENDERER_TOKEN_FILE: z.string().min(1).default("/run/quackui-renderer/token"),
  QUACKUI_SECRET_KEY: z.string().optional(),
  /** DuckDB's postgres extension (Postgres sources); unset: the repo's .duckdb-extensions/. */
  QUACKUI_DUCKDB_EXTENSION_DIR: z.string().trim().min(1).optional(),
  QUACKUI_DELIVERY_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(2),
  QUACKUI_DELIVERY_TIMEOUT_S: z.coerce.number().int().min(1).max(600).default(30),
  QUACKUI_DELIVERY_MAX_ATTACHMENT_MB: z.coerce.number().int().min(1).max(100).default(10),
  QUACKUI_DELIVERY_WEBHOOK_MAX_KB: z.coerce.number().int().min(16).max(102_400).default(1024),
  QUACKUI_DELIVERY_ALLOWED_HOSTS: z.string().optional(),
  QUACKUI_OIDC_ISSUER: z.url().optional(),
  QUACKUI_OIDC_CLIENT_ID: z.string().min(1).optional(),
  QUACKUI_OIDC_CLIENT_SECRET: z.string().min(1).optional(),
  QUACKUI_OIDC_SCOPES: z.string().default("openid email profile"),
  QUACKUI_OIDC_LABEL: z.string().trim().min(1).max(80).default("Sign in with SSO"),
  QUACKUI_OIDC_ALLOWED_DOMAINS: z.string().optional(),
  QUACKUI_OIDC_GROUPS_CLAIM: z.string().trim().min(1).default("groups"),
  QUACKUI_OIDC_GROUP_MAP: z.string().optional(),
  QUACKUI_OIDC_SESSION_MAX_HOURS: z.coerce.number().int().min(1).max(8760).default(24),
  /** Test-only: allow a plain-HTTP issuer (and endpoints) for a provider on a private test network. */
  QUACKUI_OIDC_ALLOW_HTTP: bool.default(false),
  QUACKUI_PASSWORD_LOGIN: z.enum(["all", "admins"]).default("all"),
  QUACKUI_METRICS: bool.default(true),
  QUACKUI_METRICS_TOKEN: z.string().trim().min(16).optional(),
});

const GroupMapSchema = z.record(
  z.string().min(1),
  z.union([z.string().trim().min(1), z.array(z.string().trim().min(1))]),
);

export type OidcConfig = {
  issuer: string;
  clientId: string;
  clientSecret: string;
  scopes: string;
  label: string;
  /** Lower-case domains; empty means any. */
  allowedDomains: string[];
  groupsClaim: string;
  /** Claim value → QuackUI group names. */
  groupMap: Record<string, string[]>;
  sessionMaxHours: number;
  allowHttp: boolean;
  /** `<public URL>/api/auth/oidc/callback`. */
  redirectUri: string;
};

export type RunConfig = {
  concurrency: number;
  retention: number;
  timeoutMs: number;
  maxBytes: number;
};

export type ExportConfig = {
  concurrency: number;
  queue: number;
  timeoutMs: number;
  maxBytes: number;
  pdfMaxRows: number;
  rendererUrl: string;
  /** A fixed token, or null to read `rendererTokenFile` per request. */
  rendererToken: string | null;
  rendererTokenFile: string;
};

export type DeliveryConfig = {
  concurrency: number;
  timeoutMs: number;
  maxAttachmentBytes: number;
  webhookMaxBytes: number;
  /** Lower-case host names whose webhooks may use private addresses. */
  allowedHosts: string[];
};

export type QueryConfig = {
  timeoutMs: number;
  batchTimeoutMs: number;
  batchMaxResultBytes: number;
  maxRows: number;
  maxResultBytes: number;
  concurrency: number;
  queue: number;
  memoryMb: number;
  threads: number;
  cacheTtlMs: number;
  cacheMaxBytes: number;
  cacheTotalBytes: number;
  /** Aggregate tables (pre-aggregated-tables). */
  aggregates: AggregateConfig;
};

export type AggregateConfig = {
  dir: string;
  maxRows: number;
  timeoutMs: number;
  /** How long files of replaced or deleted builds are kept for queries and runs reading them. */
  graceMs: number;
};

export type Config = {
  port: number;
  databaseUrl: string;
  publicUrl: string | undefined;
  adminEmail: string;
  adminPassword: string;
  dataDir: string;
  uploadsDir: string;
  /** Where the query and catalog workers load DuckDB's postgres extension from. */
  duckdbExtensionDir: string;
  samplesEnabled: boolean;
  sampleScale: "small" | "medium" | "large";
  logLevel: "debug" | "info" | "warn" | "error";
  maxUploadBytes: number;
  query: QueryConfig;
  /** Revisions kept per report, the current one included. */
  reportRevisions: number;
  runs: RunConfig;
  exports: ExportConfig;
  deliveries: DeliveryConfig;
  /** The key stored secrets are encrypted with, or null when not configured. */
  secretKey: Uint8Array | null;
  /** Single sign-on, or null when not configured. */
  oidc: OidcConfig | null;
  passwordLogin: "all" | "admins";
  /** Prometheus `/metrics`: on unless disabled; a bearer token when set. */
  metrics: { enabled: boolean; token: string | null };
};

export class ConfigError extends Error {}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  // Treat empty strings as unset so `${VAR:-}` in compose falls back to defaults.
  const cleaned = Object.fromEntries(
    Object.entries(env).filter(([, v]) => v !== undefined && v !== ""),
  );
  const parsed = ConfigSchema.safeParse(cleaned);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`);
    throw new ConfigError(`Invalid configuration:\n${lines.join("\n")}`);
  }
  const c = parsed.data;
  const oidc = parseOidc(c);
  if (c.QUACKUI_PASSWORD_LOGIN === "admins" && !oidc) {
    throw new ConfigError(
      "Invalid configuration:\n  QUACKUI_PASSWORD_LOGIN: 'admins' needs single sign-on (QUACKUI_OIDC_ISSUER, QUACKUI_OIDC_CLIENT_ID and QUACKUI_OIDC_CLIENT_SECRET)",
    );
  }
  return {
    port: c.PORT,
    databaseUrl: c.DATABASE_URL,
    publicUrl: c.QUACKUI_PUBLIC_URL,
    adminEmail: c.QUACKUI_ADMIN_EMAIL.trim().toLowerCase(),
    adminPassword: c.QUACKUI_ADMIN_PASSWORD,
    dataDir: c.QUACKUI_DATA_DIR,
    duckdbExtensionDir: c.QUACKUI_DUCKDB_EXTENSION_DIR ?? extensionDir({}),
    uploadsDir: c.QUACKUI_UPLOADS_DIR,
    samplesEnabled: c.QUACKUI_SAMPLES,
    sampleScale: c.QUACKUI_SAMPLE_SCALE,
    logLevel: c.QUACKUI_LOG_LEVEL,
    maxUploadBytes: c.QUACKUI_MAX_UPLOAD_MB * 1024 * 1024,
    query: {
      timeoutMs: c.QUACKUI_QUERY_TIMEOUT_S * 1000,
      batchTimeoutMs: c.QUACKUI_QUERY_BATCH_TIMEOUT_S * 1000,
      batchMaxResultBytes: c.QUACKUI_QUERY_BATCH_MAX_RESULT_MB * 1024 * 1024,
      maxRows: c.QUACKUI_QUERY_MAX_ROWS,
      maxResultBytes: c.QUACKUI_QUERY_MAX_RESULT_MB * 1024 * 1024,
      concurrency: c.QUACKUI_QUERY_CONCURRENCY,
      queue: c.QUACKUI_QUERY_QUEUE,
      memoryMb: c.QUACKUI_QUERY_MEMORY_MB,
      threads: c.QUACKUI_QUERY_THREADS,
      cacheTtlMs: c.QUACKUI_QUERY_CACHE_TTL_MIN * 60_000,
      cacheMaxBytes: c.QUACKUI_QUERY_CACHE_MAX_KB * 1024,
      cacheTotalBytes: c.QUACKUI_QUERY_CACHE_TOTAL_MB * 1024 * 1024,
      aggregates: {
        dir: c.QUACKUI_AGGREGATES_DIR,
        maxRows: c.QUACKUI_AGGREGATE_MAX_ROWS,
        timeoutMs: c.QUACKUI_AGGREGATE_TIMEOUT_S * 1000,
        graceMs:
          Math.max(
            c.QUACKUI_QUERY_TIMEOUT_S,
            c.QUACKUI_QUERY_BATCH_TIMEOUT_S,
            c.QUACKUI_RUN_TIMEOUT_S,
            c.QUACKUI_EXPORT_TIMEOUT_S,
          ) *
            1000 +
          5 * 60_000,
      },
    },
    reportRevisions: c.QUACKUI_REPORT_REVISIONS,
    runs: {
      concurrency: c.QUACKUI_RUN_CONCURRENCY,
      retention: c.QUACKUI_RUN_RETENTION,
      timeoutMs: c.QUACKUI_RUN_TIMEOUT_S * 1000,
      maxBytes: c.QUACKUI_RUN_MAX_MB * 1024 * 1024,
    },
    exports: {
      concurrency: c.QUACKUI_EXPORT_CONCURRENCY,
      queue: c.QUACKUI_EXPORT_QUEUE,
      timeoutMs: c.QUACKUI_EXPORT_TIMEOUT_S * 1000,
      maxBytes: c.QUACKUI_EXPORT_MAX_MB * 1024 * 1024,
      pdfMaxRows: c.QUACKUI_EXPORT_PDF_MAX_ROWS,
      rendererUrl: c.QUACKUI_RENDERER_URL.replace(/\/+$/, ""),
      rendererToken: c.QUACKUI_RENDERER_TOKEN ?? null,
      rendererTokenFile: c.QUACKUI_RENDERER_TOKEN_FILE,
    },
    deliveries: {
      concurrency: c.QUACKUI_DELIVERY_CONCURRENCY,
      timeoutMs: c.QUACKUI_DELIVERY_TIMEOUT_S * 1000,
      maxAttachmentBytes: c.QUACKUI_DELIVERY_MAX_ATTACHMENT_MB * 1024 * 1024,
      webhookMaxBytes: c.QUACKUI_DELIVERY_WEBHOOK_MAX_KB * 1024,
      allowedHosts: parseAllowedHosts(c.QUACKUI_DELIVERY_ALLOWED_HOSTS),
    },
    secretKey: parseSecretKey(c.QUACKUI_SECRET_KEY),
    oidc,
    passwordLogin: c.QUACKUI_PASSWORD_LOGIN,
    metrics: { enabled: c.QUACKUI_METRICS, token: c.QUACKUI_METRICS_TOKEN ?? null },
  };
}

function parseSecretKey(raw: string | undefined): Uint8Array | null {
  if (raw === undefined) return null;
  const text = raw.trim();
  const key = /^[A-Za-z0-9+/]{43}=$/.test(text) ? Buffer.from(text, "base64") : null;
  // Never echo the value: it may be a nearly right key.
  if (key?.byteLength !== 32)
    throw new ConfigError(
      "Invalid configuration:\n  QUACKUI_SECRET_KEY: must be 32 random bytes in base64 (openssl rand -base64 32)",
    );
  return new Uint8Array(key);
}

function parseAllowedHosts(raw: string | undefined): string[] {
  const hosts = (raw ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  for (const h of hosts)
    if (!/^[a-z0-9_]([a-z0-9._-]*[a-z0-9_])?$/.test(h))
      throw new ConfigError(
        `Invalid configuration:\n  QUACKUI_DELIVERY_ALLOWED_HOSTS: '${h}' is not a host name`,
      );
  return hosts;
}

function parseOidc(c: z.infer<typeof ConfigSchema>): OidcConfig | null {
  const fail = (key: string, msg: string) => {
    throw new ConfigError(`Invalid configuration:\n  ${key}: ${msg}`);
  };
  const core = {
    QUACKUI_OIDC_ISSUER: c.QUACKUI_OIDC_ISSUER,
    QUACKUI_OIDC_CLIENT_ID: c.QUACKUI_OIDC_CLIENT_ID,
    QUACKUI_OIDC_CLIENT_SECRET: c.QUACKUI_OIDC_CLIENT_SECRET,
  };
  const set = Object.entries(core).filter(([, v]) => v !== undefined);
  const extras = ["QUACKUI_OIDC_ALLOWED_DOMAINS", "QUACKUI_OIDC_GROUP_MAP"] as const;
  if (set.length === 0) {
    const stray = extras.find((k) => c[k] !== undefined);
    if (stray)
      fail(
        stray,
        "needs QUACKUI_OIDC_ISSUER, QUACKUI_OIDC_CLIENT_ID and QUACKUI_OIDC_CLIENT_SECRET",
      );
    return null;
  }
  for (const [k, v] of Object.entries(core)) {
    if (v === undefined) fail(k, "is required when single sign-on is configured");
  }
  if (!c.QUACKUI_PUBLIC_URL) fail("QUACKUI_PUBLIC_URL", "is required for single sign-on");
  const issuer = c.QUACKUI_OIDC_ISSUER as string;
  const issuerUrl = new URL(issuer);
  // An issuer identifier, not a discovery document: openid-client skips its issuer check for
  // the latter, and identities and sessions are keyed by this value.
  if (issuerUrl.pathname.includes("/.well-known/") || issuerUrl.search || issuerUrl.hash) {
    fail("QUACKUI_OIDC_ISSUER", "must be the issuer identifier, not a discovery document URL");
  }
  if (
    issuerUrl.protocol !== "https:" &&
    !(c.QUACKUI_OIDC_ALLOW_HTTP && issuerUrl.protocol === "http:")
  ) {
    fail("QUACKUI_OIDC_ISSUER", "must use https");
  }
  if (!c.QUACKUI_OIDC_SCOPES.split(/\s+/).includes("openid")) {
    fail("QUACKUI_OIDC_SCOPES", "must include openid");
  }
  const allowedDomains = (c.QUACKUI_OIDC_ALLOWED_DOMAINS ?? "")
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
  if (c.QUACKUI_OIDC_ALLOWED_DOMAINS !== undefined && allowedDomains.length === 0) {
    fail("QUACKUI_OIDC_ALLOWED_DOMAINS", "lists no domains");
  }
  for (const d of allowedDomains) {
    if (!/^[a-z0-9.-]+$/.test(d) || d.startsWith(".")) {
      fail("QUACKUI_OIDC_ALLOWED_DOMAINS", `'${d}' is not a domain`);
    }
  }
  let groupMap: Record<string, string[]> = {};
  if (c.QUACKUI_OIDC_GROUP_MAP !== undefined) {
    let raw: unknown;
    try {
      raw = JSON.parse(c.QUACKUI_OIDC_GROUP_MAP);
    } catch {
      fail("QUACKUI_OIDC_GROUP_MAP", "must be a JSON object");
    }
    const parsed = GroupMapSchema.safeParse(raw);
    if (!parsed.success) {
      fail(
        "QUACKUI_OIDC_GROUP_MAP",
        "must map claim values to a group name or a list of group names",
      );
    } else {
      groupMap = Object.fromEntries(
        Object.entries(parsed.data).map(([k, v]) => [k, Array.isArray(v) ? v : [v]]),
      );
    }
  }
  return {
    issuer,
    clientId: c.QUACKUI_OIDC_CLIENT_ID as string,
    clientSecret: c.QUACKUI_OIDC_CLIENT_SECRET as string,
    scopes: c.QUACKUI_OIDC_SCOPES.trim(),
    label: c.QUACKUI_OIDC_LABEL,
    allowedDomains,
    groupsClaim: c.QUACKUI_OIDC_GROUPS_CLAIM,
    groupMap,
    sessionMaxHours: c.QUACKUI_OIDC_SESSION_MAX_HOURS,
    allowHttp: c.QUACKUI_OIDC_ALLOW_HTTP,
    redirectUri: `${c.QUACKUI_PUBLIC_URL}/api/auth/oidc/callback`,
  };
}
