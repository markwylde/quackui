import { z } from "zod";

/** What a token can be limited to. A `:write` scope includes the `:read` scope of its area. */
export const TOKEN_SCOPES = [
  "reports:read",
  "reports:write",
  "data:read",
  "runs:read",
  "runs:write",
  "models:read",
  "models:write",
  "admin:read",
  "admin:write",
] as const;
export const TokenScopeSchema = z.enum(TOKEN_SCOPES);
export type TokenScope = z.infer<typeof TokenScopeSchema>;

export const TOKEN_PREFIX = "quackui_pat_";
export const TOKEN_MAX_DAYS = 365;
export const TOKEN_DEFAULT_DAYS = 90;
export const MAX_TOKENS_PER_USER = 50;

/** Whether a token's scopes (null: unlimited) include one. */
export function scopeAllows(scopes: readonly TokenScope[] | null, needed: TokenScope): boolean {
  if (scopes === null || scopes.includes(needed)) return true;
  const [area, level] = needed.split(":");
  return level === "read" && scopes.some((s) => s === `${area}:write`);
}

export const ApiTokenSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Null: not limited. */
  scopes: z.array(TokenScopeSchema).nullable(),
  createdAt: z.string(),
  expiresAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
export type ApiToken = z.infer<typeof ApiTokenSchema>;

export const CreateTokenRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  expiresInDays: z.number().int().min(1).max(TOKEN_MAX_DAYS),
  /** Omitted or null: not limited. */
  scopes: z
    .array(TokenScopeSchema)
    .min(1, "Choose at least one scope")
    .max(TOKEN_SCOPES.length)
    .nullish(),
});
export type CreateTokenRequest = z.infer<typeof CreateTokenRequestSchema>;

export const TokenListResponseSchema = z.object({ tokens: z.array(ApiTokenSchema) });
export type TokenListResponse = z.infer<typeof TokenListResponseSchema>;

/** The only response that holds the token itself. */
export const CreateTokenResponseSchema = z.object({ token: ApiTokenSchema, secret: z.string() });
export type CreateTokenResponse = z.infer<typeof CreateTokenResponseSchema>;
