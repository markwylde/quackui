/**
 * Security headers for every response the public web server (server.ts) produces or proxies. The Vite dev server and
 * the PDF renderer serve their own pages and don't use them.
 */

/** Nothing may frame the app. An embedding feature has to opt in explicitly. */
const FRAME_BAN = "frame-ancestors 'none'";

export const CONTENT_SECURITY_POLICY = [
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
  FRAME_BAN,
].join("; ");

/**
 * Adds the headers a response lacks. A policy the API set is kept, with the frame ban enforced
 * beside it as a second policy.
 */
export function withSecurityHeaders(res: Response): Response {
  const h = res.headers;
  if (h.has("content-security-policy")) h.append("content-security-policy", FRAME_BAN);
  else h.set("content-security-policy", CONTENT_SECURITY_POLICY);
  if (!h.has("x-content-type-options")) h.set("x-content-type-options", "nosniff");
  if (!h.has("referrer-policy")) h.set("referrer-policy", "same-origin");
  return res;
}
