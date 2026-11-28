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
  QUACKUI_RUN_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(2),
  QUACKUI_RUN_RETENTION: z.coerce.number().int().min(1).max(100_000).default(100),
  QUACKUI_RUN_TIMEOUT_S: z.coerce.number().int().min(10).max(86_400).default(3600),
  QUACKUI_RUN_MAX_MB: z.coerce.number().int().min(1).max(4096).default(25),
});

export type RunConfig = {
  concurrency: number;
  retention: number;
  timeoutMs: number;
  maxBytes: number;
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
};

export type Config = {
  port: number;
  databaseUrl: string;
  publicUrl: string | undefined;
  adminEmail: string;
  adminPassword: string;
  dataDir: string;
  uploadsDir: string;
  samplesEnabled: boolean;
  sampleScale: "small" | "medium" | "large";
  logLevel: "debug" | "info" | "warn" | "error";
  maxUploadBytes: number;
  query: QueryConfig;
  runs: RunConfig;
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
  return {
    port: c.PORT,
    databaseUrl: c.DATABASE_URL,
    publicUrl: c.QUACKUI_PUBLIC_URL,
    adminEmail: c.QUACKUI_ADMIN_EMAIL.trim().toLowerCase(),
    adminPassword: c.QUACKUI_ADMIN_PASSWORD,
    dataDir: c.QUACKUI_DATA_DIR,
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
    },
    runs: {
      concurrency: c.QUACKUI_RUN_CONCURRENCY,
      retention: c.QUACKUI_RUN_RETENTION,
      timeoutMs: c.QUACKUI_RUN_TIMEOUT_S * 1000,
      maxBytes: c.QUACKUI_RUN_MAX_MB * 1024 * 1024,
    },
  };
}
