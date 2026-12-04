/**
 * Security headers for every response the public web server (server.ts) produces or proxies. The Vite dev server and
 * the PDF renderer serve their own pages and don't use them.
 */

/**
 * An allowed origin as `@quackui/shared` stores it (CANONICAL_ORIGIN_RE there; a test keeps them
 * equal). Repeated because the web image runs this file without the workspace packages.
 */
export const FRAME_ORIGIN_RE = /^https?:\/\/(?:\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::[0-9]{1,5})?$/;

/** Nothing may frame the app, except an embedding app's page (`embedPolicy`). */
const FRAME_BAN = "frame-ancestors 'none'";

const BASE_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  // Inline styles: ECharts tooltips and dockview set style attributes.
  "style-src 'self' 'unsafe-inline'",
  // Vite inlines small assets as data: URLs.
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
];

export const CONTENT_SECURITY_POLICY = [...BASE_POLICY, FRAME_BAN].join("; ");

/**
 * The policy of an embedding app's page: the usual one, framable by exactly its origins. Origins are
 * checked again here, so nothing stored can add a directive; none left means framing stays denied.
 */
export function embedPolicy(origins: readonly string[]): string {
  const safe = origins.filter((o) => FRAME_ORIGIN_RE.test(o));
  return [...BASE_POLICY, safe.length ? `frame-ancestors ${safe.join(" ")}` : FRAME_BAN].join("; ");
}

/** Responses that carry an embed page's own policy, which must not get the frame ban added. */
const embedPages = new WeakSet<Response>();

export function asEmbedPage(res: Response, origins: readonly string[]): Response {
  res.headers.set("content-security-policy", embedPolicy(origins));
  embedPages.add(res);
  return res;
}

/**
 * Adds the headers a response lacks. A policy the API set is kept, with the frame ban enforced
 * beside it as a second policy.
 */
export function withSecurityHeaders(res: Response): Response {
  const h = res.headers;
  if (embedPages.has(res)) {
    // Its policy was set by asEmbedPage.
  } else if (h.has("content-security-policy")) h.append("content-security-policy", FRAME_BAN);
  else h.set("content-security-policy", CONTENT_SECURITY_POLICY);
  if (!h.has("x-content-type-options")) h.set("x-content-type-options", "nosniff");
  if (!h.has("referrer-policy")) h.set("referrer-policy", "same-origin");
  return res;
}
