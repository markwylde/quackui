import { EMBED_TOKEN_EXPIRED, type ShareView } from "@quackui/shared";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { embedAppId, embedTheme } from "@/components/embed/embed";
import { PRINT_WIDTH } from "@/components/print/layout";
import { PrintLayout } from "@/components/print/PrintLayout";
import type { PrintPayload } from "@/components/print/payloads";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { applyTheme } from "@/lib/theme";
import { Boundary, payloadOf } from "./SharePage";

type State =
  | { kind: "loading" }
  | { kind: "expired" }
  | { kind: "unavailable" }
  | { kind: "later"; message: string }
  | { kind: "view"; payload: PrintPayload };

const ROW_NOTICE: Record<NonNullable<ShareView["rowScope"]>, string | null> = {
  unrestricted: null,
  limited: "Data is limited: you see only some rows.",
  none: "No data is available to you.",
};

function failed(err: unknown): State {
  if (err instanceof ApiError) {
    if (err.code === EMBED_TOKEN_EXPIRED) return { kind: "expired" };
    if (err.status === 400 || err.status === 401 || err.status === 404)
      return { kind: "unavailable" };
    if (err.status === 413) return { kind: "later", message: "This report is too large to show." };
    if (err.status === 429)
      return { kind: "later", message: "Opened too often. Try again in a few minutes." };
    return { kind: "later", message: "The report can’t be shown right now." };
  }
  return { kind: "later", message: "Could not reach QuackUI." };
}

/** Reads the token once and takes it out of the address, so it isn't kept in history. */
function useToken(): string {
  const { pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  const [token] = useState(() => {
    try {
      return decodeURIComponent(hash.slice(1));
    } catch {
      return "";
    }
  });
  useEffect(() => {
    if (hash) navigate({ pathname, search }, { replace: true });
  }, [hash, pathname, search, navigate]);
  return token;
}

/**
 * An embedding app's page: a report inside another site's frame, drawn compactly with no QuackUI
 * chrome. Its only request is the view; the token came in the fragment and is sent in the body.
 */
export function EmbedPage() {
  const { pathname, search } = useLocation();
  const app = embedAppId(pathname);
  const token = useToken();
  const choice = embedTheme(search);
  useEffect(() => {
    applyTheme(choice);
    if (choice !== "system") return;
    const m = window.matchMedia?.("(prefers-color-scheme: dark)");
    const on = () => applyTheme("system");
    m?.addEventListener?.("change", on);
    return () => m?.removeEventListener?.("change", on);
  }, [choice]);
  const [state, setState] = useState<State>(
    app && token ? { kind: "loading" } : { kind: "unavailable" },
  );
  const current = useRef<AbortController | null>(null);

  const load = async () => {
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    try {
      const view = await api.viewEmbed({ app, token }, request.signal);
      if (!request.signal.aborted) setState({ kind: "view", payload: payloadOf(view, ROW_NOTICE) });
    } catch (err) {
      if (!request.signal.aborted) setState(failed(err));
    }
  };
  const start = useRef(load);
  useEffect(() => {
    if (app && token) void start.current();
    return () => current.current?.abort();
  }, [app, token]);

  const title = state.kind === "view" ? state.payload.title : "Report";
  useEffect(() => {
    document.title = title;
  }, [title]);

  switch (state.kind) {
    case "view":
      return <Fitted payload={state.payload} />;
    case "loading":
      return (
        <Message>
          <span role="status">Loading the report…</span>
        </Message>
      );
    case "expired":
      return (
        <Message>
          <span role="alert">
            This session has expired. Reload the page around it to see the report.
          </span>
        </Message>
      );
    case "unavailable":
      return (
        <Message>
          <span role="alert">This report isn’t available here.</span>
        </Message>
      );
    case "later":
      return (
        <Message>
          <span role="alert">{state.message}</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setState({ kind: "loading" });
              void load();
            }}
          >
            Try again
          </Button>
        </Message>
      );
  }
}

/** The report scaled down to the frame's width when the frame is narrower than the page. */
function Fitted({ payload }: { payload: PrintPayload }) {
  const frame = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const fit = () => setScale(Math.min(1, (el.clientWidth - 24) / PRINT_WIDTH));
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const o = new ResizeObserver(fit);
    o.observe(el);
    return () => o.disconnect();
  }, []);
  return (
    // Reports are drawn on light paper in either theme, as on share pages: the whole frame is paper.
    <main ref={frame} className="min-h-dvh overflow-auto bg-[#fff] p-3" data-embed-view>
      <div className="mx-auto w-fit" style={scale < 1 ? { zoom: scale } : undefined}>
        <Boundary>
          <PrintLayout payload={payload} />
        </Boundary>
      </div>
    </main>
  );
}

function Message({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-canvas px-4 text-center text-[13px] text-fg-3">
      {children}
    </main>
  );
}
