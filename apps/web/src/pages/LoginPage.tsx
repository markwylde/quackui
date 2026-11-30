import { isSsoErrorCode, SSO_ERROR_MESSAGES } from "@quackui/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router";
import { useMe } from "@/auth";
import { nextSearch, safeNext, signIn } from "@/browser/session";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { ApiError, api, ssoStartUrl } from "@/lib/api";
import logo from "@/logo.svg";

export function LoginPage() {
  const me = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const passwordChanged =
    (useLocation().state as { passwordChanged?: boolean } | null)?.passwordChanged === true;
  const from = safeNext(params.get("next"));
  const options = useQuery({
    queryKey: ["auth-options"],
    queryFn: api.authOptions,
    staleTime: 60_000,
  });
  const sso = options.data?.sso ?? null;
  const adminsOnly = options.data?.password === "admins";
  const ssoError = params.get("error");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // After a reset the notice shows first, even to someone signed in to another account.
  if (me.data && !passwordChanged) return <Navigate to={from} replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signIn(qc, { email, password });
      navigate(from, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reach QuackUI. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-canvas px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <img src={logo} alt="" className="mb-4 size-12" />
          <h1 className="text-2xl font-semibold">Sign in to QuackUI</h1>
          <p className="mt-1 text-[13px] text-fg-3">Self-service reporting on DuckDB</p>
        </div>
        {isSsoErrorCode(ssoError) && (
          <Alert className="mb-3.5">{SSO_ERROR_MESSAGES[ssoError]}</Alert>
        )}
        {passwordChanged && (
          <Alert tone="info" className="mb-3.5">
            Your password was changed. Sign in with the new one.
          </Alert>
        )}
        {sso && (
          <div className="mb-3.5 border border-line bg-surface px-6 py-[22px]">
            <Button asChild variant="accent" className="w-full">
              <a href={ssoStartUrl(from)}>{sso.label}</a>
            </Button>
          </div>
        )}
        <form
          onSubmit={onSubmit}
          aria-label={adminsOnly ? "Admin sign-in" : undefined}
          className="space-y-3.5 border border-line bg-surface px-6 py-[22px]"
        >
          {(sso || adminsOnly) && (
            <div>
              <h2 className="text-[13px] font-semibold">
                {adminsOnly ? "Admin sign-in" : "Or sign in with a password"}
              </h2>
              {adminsOnly && (
                <p className="mt-0.5 text-xs text-fg-3">
                  Password sign-in is for admins. Everyone else uses single sign-on.
                </p>
              )}
            </div>
          )}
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
          <Field label="Password" id="password">
            <Input
              id="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </Button>
          {options.data?.passwordReset && (
            <div className="text-center">
              <Button asChild variant="link">
                <Link to={{ pathname: "/forgot-password", search: nextSearch(params) }}>
                  Forgot password?
                </Link>
              </Button>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
