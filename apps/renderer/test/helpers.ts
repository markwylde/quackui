import type { RenderPayload } from "@quackui/shared";

export function payload(overrides: Partial<RenderPayload> = {}, mode = "plain"): RenderPayload {
  return {
    title: "Sales <by> region",
    source: "live",
    producedAt: "2026-11-28T18:14:00.000Z",
    facts: [{ label: "mode", value: mode }],
    periods: [],
    notices: [],
    definition: { blocks: [] } as unknown as RenderPayload["definition"],
    blocks: {},
    labels: {},
    maxRows: 10,
    assets: {},
    ...overrides,
  };
}

export async function post(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<Response> {
  return fetch(`${url}/render`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
}

/** Pages in a Chromium PDF (each page object is written as `/Type /Page`). */
export function pageCount(pdf: Uint8Array): number {
  return (
    Buffer.from(pdf)
      .toString("latin1")
      .match(/\/Type\s*\/Page(?!s)/g) ?? []
  ).length;
}
