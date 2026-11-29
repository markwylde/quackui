import { isSsoErrorCode, PASSWORD_MIN_LENGTH, SSO_ERROR_MESSAGES } from "@quackui/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useSearchParams } from "react-router";
import { changePassword, linkSso } from "@/browser/session";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { ApiError, api } from "@/lib/api";
import type { ThemeChoice } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { useShell } from "@/shell/context";
import { FilePage } from "@/shell/ListPreview";
import { ROLE_LABEL } from "@/shell/TitleBar";
import { ApiTokensPanel } from "./ApiTokens";
import { FormPanel } from "./parts";

/** File › Account: your details, password, API tokens, single sign-on, theme and sign out. */
export function AccountPage() {
  const shell = useShell();
  const { user } = shell;
  const options = useQuery({
    queryKey: ["auth-options"],
    queryFn: api.authOptions,
    staleTime: 60_000,
  });
  const sso = options.data?.sso ?? null;
  return (
    <FilePage title="Account" sub="Your details, password, API tokens and theme.">
      <SsoResult />
      <div className="flex flex-wrap items-start gap-3.5">
        <div className="flex min-w-0 flex-[1_1_380px] flex-col gap-3.5">
          {user.hasPassword ? (
            <PasswordForm mustChange={user.mustChangePassword} />
          ) : (
            <FormPanel title="Password">
              <p className="-mt-1.5 text-fg-3">
                You sign in with single sign-on, so this account has no password. An admin can set
                one from Users if you need it.
              </p>
            </FormPanel>
          )}
          <ApiTokensPanel />
          {sso && <SsoPanel label={sso.label} linked={user.ssoLinked} canLink={user.hasPassword} />}
        </div>
        <div className="flex min-w-0 flex-[1_1_340px] flex-col gap-3.5 lg:max-w-[420px]">
          <FormPanel title="You">
            <div className="-mt-1.5 flex flex-col gap-1">
              <span>{user.displayName}</span>
              <span className="text-fg-3">
                {user.email} · {ROLE_LABEL[user.role]}
              </span>
              <span className="pt-1 text-xs text-fg-4">
                Only an admin can change roles, from Users.
              </span>
            </div>
          </FormPanel>
          <ThemePicker />
          <FormPanel title="Sign out">
            <div className="-mt-1.5 flex items-center gap-3">
              <span className="flex-1 text-fg-3">
                Signing out asks about any unsaved documents first.
              </span>
              <Button variant="outline" onClick={() => void shell.signOut()}>
                Sign out
              </Button>
            </div>
          </FormPanel>
        </div>
      </div>
    </FilePage>
  );
}

function PasswordForm({ mustChange }: { mustChange: boolean }) {
  const qc = useQueryClient();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const mismatch = confirm.length > 0 && next !== confirm;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(false);
    if (next !== confirm) return;
    setBusy(true);
    try {
      await changePassword(qc, { currentPassword: current, newPassword: next });
      setDone(true);
      setCurrent("");
      setNext("");
      setConfirm("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormPanel title="Change password">
      <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
        {mustChange && !done && (
          <Alert tone="warning">
            You’re using a password someone else set. Choose your own to continue safely.
          </Alert>
        )}
        {error && <Alert>{error}</Alert>}
        {done && <Alert tone="info">Password changed. Your other sessions were signed out.</Alert>}
        <Field label="Current password" id="current">
          <Input
            id="current"
            type="password"
            autoComplete="current-password"
            required
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        </Field>
        <Field label="New password" id="new" hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}>
          <Input
            id="new"
            type="password"
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN_LENGTH}
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
        </Field>
        <div className="flex flex-col gap-1">
          <Field label="Confirm new password" id="confirm">
            <Input
              id="confirm"
              type="password"
              autoComplete="new-password"
              required
              aria-invalid={mismatch || undefined}
              aria-describedby={mismatch ? "confirm-error" : undefined}
              className={mismatch ? "border-bad" : undefined}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </Field>
          {mismatch && (
            <p id="confirm-error" className="text-xs text-bad">
              The new passwords don’t match.
            </p>
          )}
        </div>
        <div>
          <Button type="submit" disabled={busy || mismatch}>
            {busy ? "Saving…" : "Change password"}
          </Button>
        </div>
      </form>
    </FormPanel>
  );
}

/** The outcome of a link flow, which the provider sends back as `?sso=`. */
function SsoResult() {
  const [params] = useSearchParams();
  const code = params.get("sso");
  if (code === "linked") {
    return (
      <Alert tone="info" className="mb-3.5">
        Single sign-on is linked. You can now sign in with it.
      </Alert>
    );
  }
  if (!isSsoErrorCode(code)) return null;
  return (
    <Alert className="mb-3.5" title="Single sign-on wasn’t linked">
      {SSO_ERROR_MESSAGES[code]}
    </Alert>
  );
}

function SsoPanel({
  label,
  linked,
  canLink,
}: {
  label: string;
  linked: boolean;
  canLink: boolean;
}) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await linkSso(password);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong");
      setBusy(false);
    }
  }

  if (linked) {
    return (
      <FormPanel title="Single sign-on">
        <p className="-mt-1.5 text-fg-3">
          Linked. You can sign in with “{label}” on the sign-in page.
        </p>
      </FormPanel>
    );
  }
  if (!canLink) return null;
  return (
    <FormPanel title="Link single sign-on">
      <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
        <p className="-mt-1.5 text-fg-3">
          Sign in with your organisation’s identity provider from now on. Enter your password, then
          sign in at the provider to link it to this account.
        </p>
        {error && <Alert>{error}</Alert>}
        <Field label="Your password" id="link-password">
          <Input
            id="link-password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <div>
          <Button type="submit" variant="outline" disabled={busy}>
            {busy ? "Opening provider…" : "Link single sign-on"}
          </Button>
        </div>
      </form>
    </FormPanel>
  );
}

const THEMES: { value: ThemeChoice; label: string; swatch: string }[] = [
  {
    value: "light",
    label: "Light",
    swatch: "bg-[#faf9f5] border-[#dad6cb] shadow-[inset_0_8px_0_#1f1e1b]",
  },
  {
    value: "dark",
    label: "Dark",
    swatch: "bg-[#26251f] border-[#45433d] shadow-[inset_0_8px_0_#111]",
  },
  {
    value: "system",
    label: "System",
    swatch: "bg-[linear-gradient(90deg,#faf9f5_50%,#26251f_50%)] border-[#dad6cb]",
  },
];

function ThemePicker() {
  const { theme: choice, setTheme: set } = useShell();
  return (
    <FormPanel title="Theme">
      <div role="radiogroup" aria-label="Theme" className="-mt-1 flex gap-2">
        {THEMES.map((t) => {
          const on = choice === t.value;
          return (
            <label
              key={t.value}
              className={cn(
                "flex flex-1 cursor-pointer flex-col gap-1.5 border p-2",
                on
                  ? "border-accent-rule bg-tint shadow-[inset_0_0_0_1px_var(--color-accent-rule)]"
                  : "border-line hover:bg-hover/50",
              )}
            >
              <span aria-hidden className={cn("h-10 border", t.swatch)} />
              <span className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="theme"
                  value={t.value}
                  checked={on}
                  onChange={() => set(t.value)}
                  className="accent-[var(--color-ink)]"
                />
                {t.label}
              </span>
            </label>
          );
        })}
      </div>
    </FormPanel>
  );
}
