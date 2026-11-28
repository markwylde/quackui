/**
 * Forwarding headers the API trusts. Both the production server (server.ts) and the Vite dev proxy
 * drop whatever the client sent and set these from the connection they actually received.
 */
export const FORWARDING_HEADERS = [
  "x-forwarded-for",
  "x-forwarded-proto",
  "x-forwarded-host",
  "x-forwarded-port",
  "x-real-ip",
  "forwarded",
] as const;

export function forwardingHeaders(clientIp: string, proto: string, host: string) {
  return { "x-forwarded-for": clientIp, "x-forwarded-proto": proto, "x-forwarded-host": host };
}
