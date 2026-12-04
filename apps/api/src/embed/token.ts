/**
 * Embed tokens (embed-reports D3): compact JWS, HMAC-SHA256 only, verified by hand so no other
 * algorithm can be negotiated. The key is the app's secret string as shown to the admin, UTF-8.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  ATTRIBUTE_MAX_VALUES,
  attributeValueFits,
  canonicalAttributeValues,
  EMBED_CLOCK_SKEW_S,
  EMBED_MAX_LIFETIME_S,
  EMBED_MAX_TOKEN_BYTES,
  type EmbedClaims,
  EmbedClaimsSchema,
  type FilterValue,
} from "@quackui/shared";

const B64URL = /^[A-Za-z0-9_-]*$/;
const SIGNATURE_BYTES = 32;

/** Strict base64url: its alphabet, no padding, and the one encoding of its bytes. */
export function decodeBase64url(part: string): Uint8Array | null {
  if (!B64URL.test(part) || part.length % 4 === 1) return null;
  const bytes = Buffer.from(part, "base64url");
  return bytes.toString("base64url") === part ? new Uint8Array(bytes) : null;
}

const json = (bytes: Uint8Array): unknown => {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export type ParsedToken = {
  /** The payload before its signature is checked: only `iss` may be read from it. */
  payload: Record<string, unknown>;
  signingInput: string;
  signature: Uint8Array;
};

/** The parts of a well-formed HS256 token, or null. Nothing in it is trusted yet. */
export function parseToken(token: string): ParsedToken | null {
  if (Buffer.byteLength(token) > EMBED_MAX_TOKEN_BYTES) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts as [string, string, string];
  const header = decodeBase64url(h);
  const payload = decodeBase64url(p);
  const signature = decodeBase64url(s);
  if (!header || !payload || !signature) return null;
  const head = json(header);
  if (!isObject(head) || head.alg !== "HS256") return null;
  if (head.typ !== undefined && head.typ !== "JWT") return null;
  // A critical extension we don't understand must not be ignored.
  if (head.crit !== undefined) return null;
  const body = json(payload);
  if (!isObject(body)) return null;
  return { payload: body, signingInput: `${h}.${p}`, signature };
}

export function sign(secret: string, signingInput: string): Uint8Array {
  return new Uint8Array(createHmac("sha256", secret).update(signingInput).digest());
}

/** Whether the token was signed with this secret; constant time over equal lengths. */
export function signatureValid(secret: string, token: ParsedToken): boolean {
  if (token.signature.byteLength !== SIGNATURE_BYTES) return false;
  return timingSafeEqual(sign(secret, token.signingInput), token.signature);
}

export type ClaimsCheck =
  | { ok: true; claims: EmbedClaims }
  | { ok: false; reason: "invalid" | "expired" };

/** The claims of a token whose signature was checked, at `nowS` (seconds). */
export function checkClaims(payload: unknown, nowS: number, appId: string): ClaimsCheck {
  const parsed = EmbedClaimsSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, reason: "invalid" };
  const c = parsed.data;
  if (c.iss.toLowerCase() !== appId.toLowerCase()) return { ok: false, reason: "invalid" };
  if (c.exp <= c.iat || c.exp - c.iat > EMBED_MAX_LIFETIME_S)
    return { ok: false, reason: "invalid" };
  if (c.iat > nowS + EMBED_CLOCK_SKEW_S) return { ok: false, reason: "invalid" };
  if (nowS >= c.exp + EMBED_CLOCK_SKEW_S) return { ok: false, reason: "expired" };
  return { ok: true, claims: c };
}

/** An attribute as defined: what a token's values are checked against. */
export type DefinedAttribute = {
  id: string;
  name: string;
  kind: Parameters<typeof attributeValueFits>[0];
};

/**
 * A token's attribute values by attribute id, or null when a name is unknown or a value doesn't
 * fit. Names match ignoring case; an empty list is no values.
 */
export function resolveAttributes(
  raw: Record<string, unknown[]> | undefined,
  defined: DefinedAttribute[],
): { id: string; kind: DefinedAttribute["kind"]; name: string; vals: FilterValue[] }[] | null {
  if (!raw) return [];
  const byName = new Map(defined.map((a) => [a.name.toLowerCase(), a]));
  const out = new Map<
    string,
    { id: string; kind: DefinedAttribute["kind"]; name: string; vals: FilterValue[] }
  >();
  for (const [name, values] of Object.entries(raw)) {
    const a = byName.get(name.toLowerCase());
    if (!a || out.has(a.id)) return null;
    if (!values.every((v) => attributeValueFits(a.kind, v))) return null;
    const vals = canonicalAttributeValues(values as FilterValue[]);
    if (vals.length > ATTRIBUTE_MAX_VALUES) return null;
    out.set(a.id, { id: a.id, kind: a.kind, name: a.name, vals });
  }
  return [...out.values()];
}
