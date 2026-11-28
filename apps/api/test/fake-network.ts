/** A TLS server on loopback that stands in for every host a delivery can reach. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Address, Network } from "../src/delivery/client.ts";

const tls = (name: string) => readFileSync(join(import.meta.dir, "tls", name), "utf8");
export const CA = tls("ca.pem");
export const SERVER_TLS = { key: tls("server.key"), cert: tls("server.pem") };

export const PUBLIC: Address = { address: "93.184.215.14", family: 4 };

export type Received = {
  host: string;
  path: string;
  headers: Record<string, string>;
  body: string;
  bytes: Uint8Array;
};

type Reply = Response | Promise<Response>;

export function fakeNetwork(handle: (r: Received) => Reply = () => new Response("ok")) {
  const received: Received[] = [];
  /** Every address a connection was opened to. */
  const dialed: string[] = [];
  const hosts = new Map<string, Address[]>();
  let handler = handle;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    tls: SERVER_TLS,
    fetch: async (req) => {
      const bytes = new Uint8Array(await req.arrayBuffer());
      const r: Received = {
        host: req.headers.get("host") ?? "",
        path: new URL(req.url).pathname,
        headers: Object.fromEntries(req.headers),
        body: new TextDecoder().decode(bytes),
        bytes,
      };
      received.push(r);
      return handler(r);
    },
  });
  const network: Network = {
    resolve: async (host) => {
      const found = hosts.get(host) ?? [PUBLIC];
      if (!found.length) throw new Error("ENOTFOUND");
      return found;
    },
    ca: CA,
    dial: (address) => {
      dialed.push(address.address);
      return {
        address: { address: "127.0.0.1", family: 4 },
        port: server.port as number,
      };
    },
  };
  return {
    network,
    received,
    dialed,
    hosts,
    port: server.port as number,
    handle: (fn: typeof handle) => {
      handler = fn;
    },
    reset: () => {
      received.length = 0;
      dialed.length = 0;
    },
    close: () => server.stop(true),
  };
}

/** Slack's Web API, as far as QuackUI uses it. */
export function fakeSlack(
  opts: { reply?: (method: string, body: string) => Response | null; uploadUrl?: string } = {},
) {
  return (r: Received): Response => {
    const method = r.path.replace("/api/", "");
    const custom = opts.reply?.(method, r.body);
    if (custom) return custom;
    if (r.path.startsWith("/upload/")) return new Response("OK");
    if (method === "files.getUploadURLExternal")
      return Response.json({
        ok: true,
        upload_url: opts.uploadUrl ?? "https://files.slack.com/upload/v1/abc",
        file_id: "F1",
      });
    if (method === "chat.postMessage") return Response.json({ ok: true, channel: "C123", ts: "1" });
    if (method === "files.completeUploadExternal") return Response.json({ ok: true, files: [] });
    return Response.json({ ok: false, error: "unknown_method" });
  };
}
