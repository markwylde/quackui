import { INVALID_RESET_LINK, PASSWORD_MIN_LENGTH } from "@quackui/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { resetByLink } from "@/browser/session";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { ApiError, api } from "@/lib/api";
import { AuthCard } from "./AuthCard";

const tokenIn = (hash: string) => new URLSearchParams(hash.slice(1)).get("token") ?? "";

/** Opened from an emailed link, whose token is in the address's fragment. */
export function ResetPasswordPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { hash } = useLocation();
  const [token, setToken] = useState(() => tokenIn(hash));
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const mismatch = confirm.length > 0 && next !== confirm;
  const bad = invalid || !token;
  const options = useQuery({
    queryKey: ["auth-options"],
    queryFn: api.authOptions,
    staleTime: 60_000,
    enabled: bad,
  });

  // Out of the address bar and history. Another link opened in this tab brings a token again.
  useEffect(() => {
    const found = tokenIn(hash);
    if (!found) return;
    setToken(found);
    setInvalid(false);
    setError(null);
    setNext("");
    setConfirm("");
    void navigate("/reset-password", { replace: true });
  }, [hash, navigate]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (next !== confirm) return;
    setBusy(true);
    try {
      await resetByLink(qc, { token, newPassword: next });
      await navigate("/login", { replace: true, state: { passwordChanged: true } });
    } catch (err) {
      if (err instanceof ApiError && err.code === INVALID_RESET_LINK) setInvalid(true);
      else setError(err instanceof ApiError ? err.message : "Could not reach QuackUI. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const signIn = (
    <Button asChild variant="ghost">
      <Link to="/login">Back to sign in</Link>
    </Button>
  );
  if (bad)
    return (
      <AuthCard title="Choose a new password" below={signIn}>
        <div className="space-y-3.5">
          <Alert title="This link doesn’t work">
            It may have been used already, have expired, or be incomplete.
          </Alert>
          {options.data?.passwordReset && (
            <Button asChild className="w-full">
              <Link to="/forgot-password">Get a new link</Link>
            </Button>
          )}
        </div>
      </AuthCard>
    );
  return (
    <AuthCard
      title="Choose a new password"
      sub="You’ll be signed out everywhere, and your API tokens will stop working."
      below={signIn}
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
        {error && <Alert>{error}</Alert>}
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
        <Button type="submit" className="w-full" disabled={busy || mismatch}>
          {busy ? "Saving…" : "Set new password"}
        </Button>
      </form>
    </AuthCard>
  );
}
