import { type FormEvent, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { nextSearch } from "@/browser/session";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { ApiError, api } from "@/lib/api";
import { AuthCard } from "./AuthCard";

/** Asks for a reset link. What it says never depends on whether the account exists. */
export function ForgotPasswordPage() {
  const [params] = useSearchParams();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.forgotPassword({ email });
      setSent(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reach QuackUI. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard
      title="Forgot your password?"
      sub="Enter your email address to get a link for choosing a new one."
      below={
        <Button asChild variant="ghost">
          <Link to={{ pathname: "/login", search: nextSearch(params) }}>Back to sign in</Link>
        </Button>
      }
    >
      {sent ? (
        <Alert tone="info" title="Check your email">
          If that address belongs to an account whose password can be reset, a link is on its way.
          It works once, for one hour.
        </Alert>
      ) : (
        <form onSubmit={onSubmit} className="space-y-3.5">
          {error && <Alert>{error}</Alert>}
          <Field label="Email" id="email">
            <Input
              id="email"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? "Sending…" : "Send link"}
          </Button>
        </form>
      )}
    </AuthCard>
  );
}
