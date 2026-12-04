import {
  type ExportNotice,
  SHARE_PASSWORD_REQUIRED,
  SHARE_PASSWORD_WRONG,
  type ShareView,
} from "@quackui/shared";
import { Component, type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { PrintLayout } from "@/components/print/PrintLayout";
import type { PrintPayload } from "@/components/print/payloads";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { ApiError, api } from "@/lib/api";
import { useTheme } from "@/lib/theme";
import logo from "@/logo.svg";

type State =
  | { kind: "loading" }
  | { kind: "password"; error: string | null }
  | { kind: "gone" }
  | { kind: "later"; message: string }
  | { kind: "view"; payload: PrintPayload };

const ROW_NOTICE = {
  unrestricted: null,
  limited: "Data is limited: this link shows only some rows.",
  none: "No data is available: this link may show no rows.",
} as const;

/** What PrintLayout draws for a view of a link or an embed. */
export function payloadOf(
  v: ShareView,
  rowNotice: Record<NonNullable<ShareView["rowScope"]>, string | null> = ROW_NOTICE,
): PrintPayload {
  const notice = (code: ExportNotice["code"], message: string): ExportNotice => ({ code, message });
  const rows = v.rowScope && rowNotice[v.rowScope];
  return {
    title: v.title,
    source: "live",
    producedAt: v.producedAt,
    facts: v.facts,
    periods: v.periods,
    notices: [
      ...(rows ? [notice("rows_limited", rows)] : []),
      ...(v.columnsMasked
        ? [notice("columns_masked", "Some values are hidden and show as •••.")]
        : []),
    ],
    definition: v.definition,
    blocks: v.blocks as PrintPayload["blocks"],
    labels: v.labels,
    maxRows: v.maxRows,
    assets: v.assets,
    inlineImages: true,
  };
}

function failed(err: unknown, hadPassword: boolean): State {
  if (err instanceof ApiError) {
    if (err.code === SHARE_PASSWORD_REQUIRED) return { kind: "password", error: null };
    if (err.code === SHARE_PASSWORD_WRONG)
      return { kind: "password", error: "That isn’t the password. Try again." };
    if (err.status === 404 || err.status === 400) return { kind: "gone" };
    if (err.status === 429)
      return {
        kind: "later",
        message: hadPassword
          ? "Too many attempts. Try again in a few minutes."
          : "This link was opened too often. Try again in a few minutes.",
      };
    if (err.status === 413)
      return { kind: "later", message: "This report is too large to show here." };
    return { kind: "later", message: "The report can’t be shown right now. Try again later." };
  }
  return { kind: "later", message: "Could not reach QuackUI. Try again." };
}

/**
 * A share link's page: the report for someone who needn't have an account. It stands outside the
 * desktop window and its only request is the view. The password stays in this page's memory.
 */
export function SharePage() {
  useTheme();
  const { hash } = useLocation();
  // Another link opened in the same tab starts over.
  return <LinkView key={hash} secret={hash.slice(1)} />;
}

function LinkView({ secret }: { secret: string }) {
  const [state, setState] = useState<State>(secret ? { kind: "loading" } : { kind: "gone" });
  const password = useRef<string | undefined>(undefined);
  const current = useRef<AbortController | null>(null);

  const load = async () => {
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    try {
      const view = await api.viewShareLink(
        { secret, ...(password.current === undefined ? {} : { password: password.current }) },
        request.signal,
      );
      if (!request.signal.aborted) setState({ kind: "view", payload: payloadOf(view) });
    } catch (err) {
      if (!request.signal.aborted) setState(failed(err, password.current !== undefined));
    }
  };
  const start = useRef(load);
  useEffect(() => {
    if (secret) void start.current();
    return () => current.current?.abort();
  }, [secret]);

  const title = state.kind === "view" ? state.payload.title : "Shared report";
  useEffect(() => {
    document.title = `${title} · QuackUI`;
  }, [title]);

  switch (state.kind) {
    case "view":
      return (
        <main className="h-full overflow-auto bg-canvas p-4 sm:p-8">
          {/* Paper is white in both themes, as the report on it is. */}
          <div className="mx-auto w-fit border border-line bg-[#fff] p-6">
            <Boundary>
              <PrintLayout payload={state.payload} />
            </Boundary>
          </div>
        </main>
      );
    case "loading":
      return (
        <Notice title="Shared report">
          <p role="status" className="text-fg-3">
            Loading the report…
          </p>
        </Notice>
      );
    case "gone":
      return (
        <Notice title="This link doesn’t work">
          <p className="text-fg-3">
            It may be mistyped, expired or turned off. Ask whoever sent it for a new one.
          </p>
        </Notice>
      );
    case "later":
      return (
        <Notice title="Can’t show the report">
          <p role="alert" className="text-fg-3">
            {state.message}
          </p>
          <Button
            variant="outline"
            onClick={() => {
              setState({ kind: "loading" });
              void load();
            }}
          >
            Try again
          </Button>
        </Notice>
      );
    case "password":
      return (
        <Notice title="This link needs a password">
          <PasswordForm
            error={state.error}
            submit={(p) => {
              password.current = p;
              return load();
            }}
          />
        </Notice>
      );
  }
}

function PasswordForm({
  error,
  submit,
}: {
  error: string | null;
  submit: (password: string) => Promise<void>;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    await submit(value);
    setBusy(false);
  }
  return (
    <form
      onSubmit={onSubmit}
      className="w-full space-y-3.5 border border-line bg-surface px-6 py-[22px] text-left"
    >
      {error && <Alert>{error}</Alert>}
      <Field label="Password" id="share-link-password">
        <Input
          id="share-link-password"
          type="password"
          autoComplete="off"
          required
          maxLength={200}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          autoFocus
        />
      </Field>
      <Button type="submit" className="w-full" disabled={busy}>
        {busy ? "Opening…" : "Open report"}
      </Button>
    </form>
  );
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="flex min-h-full items-center justify-center bg-canvas px-4 text-[13px]">
      <div className="flex w-full max-w-sm flex-col items-center gap-4 text-center">
        <img src={logo} alt="" className="size-12" />
        <h1 className="text-2xl font-semibold">{title}</h1>
        {children}
      </div>
    </main>
  );
}

/** A report that can't be drawn says so instead of leaving an empty page. */
export class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <p role="alert">This report can’t be drawn in this browser.</p>
    ) : (
      this.props.children
    );
  }
}
