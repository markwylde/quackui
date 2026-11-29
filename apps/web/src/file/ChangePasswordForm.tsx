import { PASSWORD_MIN_LENGTH } from "@quackui/shared";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { ME_KEY } from "@/auth";
import { changePassword } from "@/browser/session";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { ApiError } from "@/lib/api";

/** Change your own password: current, new and confirmation. */
export function ChangePasswordForm({
  onSubmitted,
  onChanged,
}: {
  onSubmitted?: () => void;
  onChanged?: () => void;
}) {
  const qc = useQueryClient();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mismatch = confirm.length > 0 && next !== confirm;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    onSubmitted?.();
    if (next !== confirm) return;
    setBusy(true);
    try {
      await changePassword(qc, { currentPassword: current, newPassword: next });
      setCurrent("");
      setNext("");
      setConfirm("");
      onChanged?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong");
      // Another tab may have changed it already, or the response was lost.
      void qc.invalidateQueries({ queryKey: ME_KEY });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
      {error && <Alert>{error}</Alert>}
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
  );
}
