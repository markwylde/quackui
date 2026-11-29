import type { User } from "@quackui/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useNavigate } from "react-router";
import { ME_KEY } from "@/auth";
import { signOutRestricted } from "@/browser/session";
import { Button } from "@/components/ui/button";
import { ChangePasswordForm } from "@/file/ChangePasswordForm";
import logo from "@/logo.svg";

/**
 * Stands in for the desktop window while the session must change its password. The address stays,
 * so the window opens the requested page afterwards.
 */
export function ChangePasswordPage({ user }: { user: User }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  // Nothing another account loaded in this window may reappear once the window opens.
  useEffect(() => {
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== ME_KEY[0] });
  }, [qc]);
  return (
    <div className="flex min-h-full items-center justify-center bg-canvas px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <img src={logo} alt="" className="mb-4 size-12 rounded-[10px]" />
          <h1 className="text-2xl font-semibold">Choose a new password</h1>
          <p className="mt-1 text-[13px] text-fg-3">
            The password for {user.email} was set for you. Choose your own to continue.
          </p>
        </div>
        <div className="border border-line bg-surface px-6 py-[22px]">
          <ChangePasswordForm />
        </div>
        <div className="mt-3.5 flex justify-center">
          <Button variant="ghost" onClick={() => void signOutRestricted(qc, navigate)}>
            Sign out
          </Button>
        </div>
      </div>
    </div>
  );
}
