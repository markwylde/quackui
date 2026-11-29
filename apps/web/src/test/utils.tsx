import type { User } from "@quackui/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { App } from "../App";
import { LayoutModeContext } from "../shell/WorkspaceView";

export const admin: User = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "admin@quackui.local",
  displayName: "Administrator",
  role: "admin",
  disabled: false,
  mustChangePassword: false,
  hasPassword: true,
  ssoLinked: false,
  createdAt: "2026-01-01T00:00:00.000Z",
};
export const viewer: User = {
  ...admin,
  id: "00000000-0000-4000-8000-000000000002",
  email: "v@x.io",
  displayName: "Vera Viewer",
  role: "viewer",
};

type Handler = (req: {
  method: string;
  path: string;
  /** The query string, when there is one. */
  search?: string;
  body: unknown;
}) =>
  | { status?: number; body?: unknown }
  | Response
  | undefined
  | Promise<{ status?: number; body?: unknown } | Response | undefined>;

/** Install a fake fetch that routes "METHOD /path" to handlers; records calls. */
export function mockApi(handlers: Record<string, Handler | { status?: number; body?: unknown }>) {
  const calls: { method: string; path: string; search?: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost:8080");
    const method = (init?.method ?? "GET").toUpperCase();
    const body =
      init?.body instanceof FormData
        ? init.body
        : init?.body
          ? JSON.parse(String(init.body))
          : undefined;
    const call = { method, path: url.pathname, ...(url.search && { search: url.search }), body };
    calls.push(call);
    const h = handlers[`${method} ${url.pathname}`];
    const out = typeof h === "function" ? await h(call) : h;
    // A handler may answer with a raw response (a file download, custom headers).
    if (out instanceof Response) return out;
    if (!out)
      return new Response(JSON.stringify({ error: { code: "not_found", message: "Not found" } }), {
        status: 404,
      });
    const status = out.status ?? 200;
    return new Response(status === 204 ? null : JSON.stringify(out.body ?? {}), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return calls;
}

export const healthReady = {
  body: { status: "ok", checks: { database: { status: "ok" } }, samples: { status: "ready" } },
};

/** Forget saved workspaces, so each test starts with no open documents unless it says otherwise. */
export function clearWorkspaces() {
  for (const k of Object.keys(localStorage))
    if (k.startsWith("quackui.ws.")) localStorage.removeItem(k);
}

export function renderApp(path: string, { keepWorkspace = false } = {}) {
  if (!keepWorkspace) clearWorkspaces();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: "*", element: <App /> }], { initialEntries: [path] });
  const out = render(
    <QueryClientProvider client={qc}>
      <LayoutModeContext.Provider value="static">
        <RouterProvider router={router} />
      </LayoutModeContext.Provider>
    </QueryClientProvider>,
  );
  return Object.assign(out, { router, qc });
}
