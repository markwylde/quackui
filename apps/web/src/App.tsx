import { SHARE_PATH } from "@quackui/shared";
import { Route, Routes, useLocation } from "react-router";
import { RequireAuth, useUnauthorizedRedirect } from "./auth";
import { useSessionCommands } from "./browser/session";
import { ChangePasswordPage } from "./pages/ChangePasswordPage";
import { LoginPage } from "./pages/LoginPage";
import { SharePage } from "./pages/SharePage";
import { Shell } from "./shell/Shell";

/**
 * Sign-in, then the desktop window. The window reads every address itself (File pages and
 * documents), so it is one catch-all route keyed by user: signing in as someone else starts a
 * fresh workspace. Until a required password change is made, the change page stands in for it.
 */
export function App() {
  const { pathname } = useLocation();
  // Outside sign-in and everything that asks who is signed in.
  return pathname.replace(/\/+$/, "") === SHARE_PATH ? <SharePage /> : <SignedIn />;
}

function SignedIn() {
  useUnauthorizedRedirect();
  useSessionCommands();
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        path="/*"
        element={
          <RequireAuth>
            {(user) =>
              user.mustChangePassword ? (
                <ChangePasswordPage key={user.id} user={user} />
              ) : (
                <Shell key={user.id} user={user} />
              )
            }
          </RequireAuth>
        }
      />
    </Routes>
  );
}
