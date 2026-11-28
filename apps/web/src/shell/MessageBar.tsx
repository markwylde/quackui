import { AlertTriangle } from "lucide-react";
import { Link } from "react-router";
import { useShell } from "./context";

export function MessageBar() {
  const { user } = useShell();
  // An account without a password (single sign-on) has nothing to change.
  if (!user.mustChangePassword || !user.hasPassword) return null;
  return (
    <div
      role="status"
      className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-warn-line bg-warn-bg px-3.5 py-1 text-xs text-warn-fg"
    >
      <AlertTriangle aria-hidden className="size-[15px] text-warn-icon" strokeWidth={2} />
      <strong className="font-semibold">Security</strong>
      <span>
        You're still using the default admin password. Change it before you share QuackUI with your
        team.
      </span>
      <Link
        to="/account"
        className="inline-flex h-6 items-center border border-[#c9a93a] bg-surface px-2.5 font-medium text-fg hover:bg-hover"
      >
        Change password
      </Link>
    </div>
  );
}
