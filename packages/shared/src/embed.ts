/** Embedding reports in other applications (embed-reports). */
import { z } from "zod";

/** Where an app's embed page lives: `/embed/<app id>#<token>`. The token never reaches a server path. */
export const EMBED_PATH = "/embed";
export const MAX_EMBED_APPS = 100;
export const EMBED_MAX_ORIGINS = 20;
export const EMBED_MAX_GROUPS = 20;
/** Longest a token may live, `exp − iat`, in seconds. */
export const EMBED_MAX_LIFETIME_S = 600;
/** Clock difference allowed between the host and QuackUI, in seconds. */
export const EMBED_CLOCK_SKEW_S = 60;
export const EMBED_MAX_TOKEN_BYTES = 8 * 1024;
export const EMBED_MAX_SUB = 200;

export const EMBED_TOKEN_INVALID = "embed_token_invalid";
export const EMBED_TOKEN_EXPIRED = "embed_token_expired";
export const EMBED_NOT_FOUND = "embed_not_found";

/** An allowed origin as stored and as put in `frame-ancestors`: nothing that could add a directive. */
export const CANONICAL_ORIGIN_RE = /^https?:\/\/(?:\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::[0-9]{1,5})?$/;

const LOOPBACK = /^(?:localhost|127(?:\.[0-9]{1,3}){3}|\[::1\])$/;

/**
 * The canonical form of an allowed origin (`scheme://host[:port]`, lower case, default port
 * dropped, international names in punycode), or null when it isn't one: a path, query, fragment,
 * user, wildcard, or `http` other than to the local machine.
 */
export function canonicalOrigin(input: string): string | null {
  const raw = input.trim();
  if (!raw || raw.includes("*") || /\s/.test(raw)) return null;
  // Only `scheme://authority`, with at most a trailing slash.
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]+)\/?$/.exec(raw);
  if (!m) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || !url.hostname) return null;
  if (url.protocol === "http:" && !LOOPBACK.test(url.hostname)) return null;
  const origin = url.origin;
  return CANONICAL_ORIGIN_RE.test(origin) ? origin : null;
}

const OriginSchema = z
  .string()
  .max(300)
  .transform((v, ctx) => {
    const origin = canonicalOrigin(v);
    if (origin === null) {
      ctx.addIssue({
        code: "custom",
        message: `"${v.slice(0, 100)}" isn't an origin: use https://host[:port], or http only for localhost`,
      });
      return z.NEVER;
    }
    return origin;
  });

const OriginsSchema = z
  .array(OriginSchema)
  .min(1, "Add at least one allowed origin")
  .max(EMBED_MAX_ORIGINS)
  .transform((list) => [...new Set(list)].sort());

const GroupsSchema = z
  .array(z.uuid())
  .min(1, "Choose at least one group")
  .max(EMBED_MAX_GROUPS)
  .transform((list) => [...new Set(list.map((g) => g.toLowerCase()))]);

const NameSchema = z.string().trim().min(1).max(100);

export const CreateEmbedAppRequestSchema = z.strictObject({
  name: NameSchema,
  origins: OriginsSchema,
  groupIds: GroupsSchema,
});
export type CreateEmbedAppRequest = z.input<typeof CreateEmbedAppRequestSchema>;

export const UpdateEmbedAppRequestSchema = z.strictObject({
  name: NameSchema.optional(),
  origins: OriginsSchema.optional(),
  groupIds: GroupsSchema.optional(),
});
export type UpdateEmbedAppRequest = z.input<typeof UpdateEmbedAppRequestSchema>;

export const EmbedAppSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  origins: z.array(z.string()),
  groups: z.array(z.object({ id: z.uuid(), name: z.string() })),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
export type EmbedApp = z.infer<typeof EmbedAppSchema>;

export const EmbedAppListResponseSchema = z.object({ apps: z.array(EmbedAppSchema) });
export const EmbedAppResponseSchema = z.object({ app: EmbedAppSchema });

/** The only responses that hold a secret: creating an app and rotating its secret. */
export const EmbedAppSecretResponseSchema = z.object({ app: EmbedAppSchema, secret: z.string() });
export type EmbedAppSecretResponse = z.infer<typeof EmbedAppSecretResponseSchema>;

/** The origins that may frame an app's embed page. Public: they are in that page's policy anyway. */
export const EmbedFrameResponseSchema = z.object({ origins: z.array(z.string()) });

export const EmbedViewRequestSchema = z.object({
  app: z.uuid(),
  token: z.string().min(1).max(EMBED_MAX_TOKEN_BYTES),
});
export type EmbedViewRequest = z.infer<typeof EmbedViewRequestSchema>;

/**
 * The claims of an embed token. Attribute values are checked against each attribute's kind by
 * the API, which knows the kinds. Other claims are ignored.
 */
export const EmbedClaimsSchema = z.object({
  iss: z.uuid(),
  report: z.uuid(),
  group: z.uuid(),
  sub: z.string().min(1).max(EMBED_MAX_SUB),
  iat: z.number().int(),
  exp: z.number().int(),
  attributes: z.record(z.string().min(1).max(100), z.array(z.unknown()).max(1000)).optional(),
});
export type EmbedClaims = z.infer<typeof EmbedClaimsSchema>;
