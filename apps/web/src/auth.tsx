import type { Role, User } from "@quackui/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect } from "react";
import { Navigate, useLocation } from "react-router";
import { api, PASSWORD_CHANGE_EVENT, UNAUTHORIZED_EVENT } from "./lib/api";
import { NotAuthorized } from "./pages/NotAuthorized";

export const ME_KEY = ["me"] as const;

export function useMe() {
  return useQuery({ queryKey: ME_KEY, queryFn: api.me, staleTime: 60_000 });
}

/** Any API 401 (expired session, revoked user) drops the cached user, which redirects to login. */
export function useUnauthorizedRedirect() {
  const qc = useQueryClient();
  useEffect(() => {
    const onUnauthorized = () => qc.setQueryData(ME_KEY, null);
    // The session became restricted, or another account signed in from another window.
    const onPasswordChange = () => void qc.invalidateQueries({ queryKey: ME_KEY });
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    window.addEventListener(PASSWORD_CHANGE_EVENT, onPasswordChange);
    return () => {
      window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
      window.removeEventListener(PASSWORD_CHANGE_EVENT, onPasswordChange);
    };
  }, [qc]);
}

export function FullPageSpinner() {
  return (
    <div className="flex h-full items-center justify-center" aria-busy="true">
      <div className="size-6 animate-spin rounded-full border-2 border-line border-t-fg" />
    </div>
  );
}

export function RequireAuth({ children }: { children: (user: User) => ReactNode }) {
  const me = useMe();
  const location = useLocation();
  if (me.isPending) return <FullPageSpinner />;
  if (!me.data) {
    return (
      <Navigate
        to={`/login?next=${encodeURIComponent(`${location.pathname}${location.search}`)}`}
        replace
      />
    );
  }
  return <>{children(me.data)}</>;
}

const RANK: Record<Role, number> = { viewer: 0, editor: 1, admin: 2 };
export const hasRole = (user: User, role: Role) => RANK[user.role] >= RANK[role];

export function RequireRole({
  user,
  minRole,
  children,
}: {
  user: User;
  minRole: Role;
  children: ReactNode;
}) {
  return hasRole(user, minRole) ? children : <NotAuthorized />;
}
