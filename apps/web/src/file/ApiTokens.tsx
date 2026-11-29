import {
  type ApiToken,
  TOKEN_DEFAULT_DAYS,
  TOKEN_MAX_DAYS,
  TOKEN_SCOPES,
  type TokenScope,
  type User,
} from "@quackui/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";
import { askToDelete, useDecisions } from "@/browser/decisions";
import { when } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ApiError, api } from "@/lib/api";
import { tokensKey, userTokensKey } from "@/lib/keys";
import { useShell } from "@/shell/context";
import { PreviewSection } from "@/shell/ListPreview";
import { FormPanel } from "./parts";

const SCOPE_LABEL: Record<TokenScope, string> = {
  "reports:read": "Read reports and folders",
  "reports:write": "Change reports and folders",
  "data:read": "Query models and export reports",
  "runs:read": "Read runs, schedules and deliveries",
  "runs:write": "Start runs, change schedules and send",
  "models:read": "Read models and sources",
  "models:write": "Change models and sources",
  "admin:read": "Read users, groups and permissions",
  "admin:write": "Change groups, permissions and destinations",
};
const EXPIRY_DAYS = [7, 30, TOKEN_DEFAULT_DAYS, 180, TOKEN_MAX_DAYS];

const message = (err: unknown) => (err instanceof ApiError ? err.message : "Something went wrong");
const isExpired = (t: ApiToken) => new Date(t.expiresAt).getTime() <= Date.now();
const withYear = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/** Tokens with what they can do, when they end, and a confirmed Revoke. */
function TokenRows({
  tokens,
  revoke,
}: {
  tokens: ApiToken[];
  revoke: (t: ApiToken) => Promise<unknown>;
}) {
  const decisions = useDecisions();
  const ask = (t: ApiToken) => {
    void askToDelete(
      decisions.ask,
      `token:${t.id}`,
      `Revoke ${t.name}?`,
      "Scripts using this token stop working at once. This can’t be undone.",
      "Revoke token",
      () => revoke(t),
    ).catch(() => {});
  };
  return (
    <ul className="flex flex-col gap-2">
      {tokens.map((t) => (
        <li key={t.id} className="flex items-center justify-between gap-3 text-[12.5px]">
          <span className="flex min-w-0 flex-col">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-fg">{t.name}</span>
              {isExpired(t) && <Badge tone="red">Expired</Badge>}
            </span>
            <span className="text-xs text-fg-3">
              {t.scopes ? t.scopes.join(", ") : "Full access"}
            </span>
            <span className="text-xs text-fg-4">
              {isExpired(t) ? "Expired" : "Expires"} {withYear(t.expiresAt)} ·{" "}
              {t.lastUsedAt ? `last used ${when(t.lastUsedAt)}` : "never used"}
            </span>
          </span>
          <Button size="sm" variant="ghost" aria-label={`Revoke ${t.name}`} onClick={() => ask(t)}>
            Revoke
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** File › Account: your API tokens. */
export function ApiTokensPanel() {
  const qc = useQueryClient();
  const { user } = useShell();
  const key = tokensKey(user.id);
  const tokens = useQuery({ queryKey: key, queryFn: api.listTokens });
  const [creating, setCreating] = useState(false);
  const revoke = useMutation({
    mutationFn: (t: ApiToken) => api.revokeToken(t.id),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
  return (
    <FormPanel title="API tokens">
      <p className="-mt-1.5 text-fg-3">
        Let scripts call QuackUI as you. A token can never do more than you can.
      </p>
      {tokens.error && <Alert>{message(tokens.error)}</Alert>}
      {tokens.data && tokens.data.length > 0 && (
        <TokenRows tokens={tokens.data} revoke={revoke.mutateAsync} />
      )}
      {tokens.data?.length === 0 && <p className="text-fg-4">You have no API tokens.</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="outline"
          disabled={user.mustChangePassword}
          onClick={() => setCreating(true)}
        >
          Create token
        </Button>
        {user.mustChangePassword && (
          <span className="text-xs text-fg-4">Change your password first.</span>
        )}
      </div>
      {creating && <CreateTokenDialog onClose={() => setCreating(false)} />}
    </FormPanel>
  );
}

function CreateTokenDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { user } = useShell();
  const [name, setName] = useState("");
  const [days, setDays] = useState(TOKEN_DEFAULT_DAYS);
  const [limited, setLimited] = useState(false);
  const [scopes, setScopes] = useState<TokenScope[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Held here only, and gone when the dialog closes: a query or mutation would cache it.
  const [secret, setSecret] = useState<string | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const body = { name, expiresInDays: days, scopes: limited ? scopes : null };
      setSecret((await api.createToken(body)).secret);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
      // After a lost response too: the token may exist.
      void qc.invalidateQueries({ queryKey: tokensKey(user.id) });
    }
  }

  if (secret !== null) return <NewTokenDialog secret={secret} name={name} onClose={onClose} />;
  return (
    // Not closable while creating: the token would exist without ever being shown.
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()} title="Create API token">
      <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
        {error && <Alert>{error}</Alert>}
        <Field label="Name" id="token-name" hint="What will use it, such as “Nightly export”.">
          <Input
            id="token-name"
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="Expires after" id="token-days">
          <Select id="token-days" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {EXPIRY_DAYS.map((d) => (
              <option key={d} value={d}>
                {d} days
              </option>
            ))}
          </Select>
        </Field>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-xs font-medium text-fg-2">Access</legend>
          <Choice
            type="radio"
            checked={!limited}
            onChange={() => setLimited(false)}
            label="Everything I can do, except manage accounts, passwords and tokens"
          />
          <Choice
            type="radio"
            checked={limited}
            onChange={() => setLimited(true)}
            label="Only what I choose"
          />
          {limited && (
            <div className="mt-1 flex flex-col gap-1.5 pl-5">
              {TOKEN_SCOPES.map((s) => {
                const [area, level] = s.split(":");
                // Writing includes reading in the same area.
                const implied =
                  level === "read" && scopes.some((other) => other === `${area}:write`);
                return (
                  <Choice
                    key={s}
                    type="checkbox"
                    checked={implied || scopes.includes(s)}
                    disabled={implied}
                    onChange={(on) =>
                      setScopes((cur) => (on ? [...cur, s] : cur.filter((x) => x !== s)))
                    }
                    label={SCOPE_LABEL[s]}
                    code={s}
                  />
                );
              })}
            </div>
          )}
        </fieldset>
        <DialogActions>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || (limited && scopes.length === 0)}>
            {busy ? "Creating…" : "Create token"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function Choice({
  type,
  checked,
  disabled,
  onChange,
  label,
  code,
}: {
  type: "radio" | "checkbox";
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
  label: string;
  code?: string;
}) {
  return (
    <label className="flex items-start gap-2">
      <input
        type={type}
        name={type === "radio" ? "token-access" : undefined}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 size-3.5 shrink-0 accent-[var(--color-ink)]"
      />
      <span className="flex-1">{label}</span>
      {code && <code className="font-mono text-xs text-fg-4">{code}</code>}
    </label>
  );
}

/** The one time a token is shown. */
function NewTokenDialog({
  secret,
  name,
  onClose,
}: {
  secret: string;
  name: string;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState("");
  async function copy() {
    try {
      // Undefined outside a secure context (plain HTTP on another host).
      await navigator.clipboard.writeText(secret);
      setNote("Copied.");
    } catch {
      input.current?.select();
      setNote("Press Ctrl+C or ⌘C to copy.");
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Copy your API token" explicitClose>
      <div className="flex flex-col gap-3.5">
        <Alert tone="warning">
          This is the only time the token is shown. Keep it like a password.
        </Alert>
        <Field label={`Token for ${name}`} id="token-secret">
          <div className="flex gap-2">
            <Input
              ref={input}
              id="token-secret"
              readOnly
              autoComplete="off"
              spellCheck={false}
              className="font-mono text-xs"
              value={secret}
              onFocus={(e) => e.target.select()}
            />
            <Button type="button" variant="outline" onClick={() => void copy()}>
              Copy
            </Button>
          </div>
        </Field>
        <p role="status" className="min-h-4 text-xs text-fg-4">
          {note}
        </p>
        <DialogActions>
          <Button type="button" onClick={onClose}>
            Done
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}

/** File › Users: a user's API tokens, for an admin to revoke. */
export function UserTokens({ user }: { user: User }) {
  const qc = useQueryClient();
  const key = userTokensKey(user.id);
  const tokens = useQuery({ queryKey: key, queryFn: () => api.listUserTokens(user.id) });
  const revoke = useMutation({
    mutationFn: (t: ApiToken) => api.revokeUserToken(user.id, t.id),
    onSettled: async () => {
      await qc.invalidateQueries({ queryKey: key });
      await qc.invalidateQueries({ queryKey: tokensKey(user.id) });
    },
  });
  return (
    <PreviewSection
      title="API tokens"
      empty={
        tokens.error ? message(tokens.error) : tokens.isPending ? "Loading…" : "No API tokens."
      }
    >
      {tokens.data?.length ? (
        <TokenRows tokens={tokens.data} revoke={revoke.mutateAsync} />
      ) : undefined}
    </PreviewSection>
  );
}
